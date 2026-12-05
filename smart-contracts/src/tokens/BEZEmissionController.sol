// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// Funciones de `owner` del BEZ-Coin desplegado en Polygon (0xEcBa…11A8).
interface IBEZOwnable {
    function owner() external view returns (address);
    function mint(address to, uint256 amount) external;
    function pause() external;
    function unpause() external;
    function transferOwnership(address newOwner) external;
}

/**
 * @title BEZEmissionController
 * @notice Pensado para ser el `owner` del BEZ-Coin (ADR-003, opción C). El token no
 *         tiene tope de emisión; este contrato se lo pone desde fuera, sin migrar BEZ:
 *
 *   - `mint` solo en dos pasos: anuncio y ejecución pasado `mintDelay` (mínimo 48 h),
 *     con un máximo por ventana de 30 días y un máximo acumulado inmutables. Quemar BEZ
 *     no devuelve cupo.
 *   - Pausa inmediata por el administrador o el guardián; reanudar, solo el administrador.
 *   - El guardián puede cancelar emisiones y migraciones anunciadas. Cambiarlo también
 *     lleva `mintDelay`, para que quien robe la administración no quite el veto al momento.
 *   - Sacar la propiedad del token de este contrato es la única vía que levanta los topes:
 *     exige anuncio y `migrationDelay` (mínimo 30 días).
 *   - No expone `renounceOwnership`.
 *
 * Las ventanas son fijas desde el despliegue: a caballo entre dos pueden emitirse hasta
 * dos máximos de ventana seguidos. El máximo acumulado no tiene esa holgura.
 *
 * SIN AUDITAR. No desplegar en mainnet ni cederle la propiedad antes de auditoría externa.
 */
contract BEZEmissionController {
    uint256 public constant WINDOW = 30 days;
    uint256 public constant GRACE = 14 days;
    uint256 public constant MIN_MINT_DELAY = 48 hours;
    uint256 public constant MIN_MIGRATION_DELAY = 30 days;

    enum Kind { None, Mint, Guardian, Migration }

    struct Operation {
        Kind kind;
        address target; // destinatario, guardián nuevo u owner nuevo
        uint256 amount; // solo Mint
        uint64 readyAt;
    }

    IBEZOwnable public immutable token;
    address public immutable admin;
    uint256 public immutable windowCap;
    uint256 public immutable lifetimeCap;
    uint256 public immutable mintDelay;
    uint256 public immutable migrationDelay;
    uint256 public immutable start;

    address public guardian;
    uint256 public totalMinted;
    uint256 public operationCount;
    mapping(uint256 => Operation) public operations;
    mapping(uint256 => uint256) public mintedInWindow;

    event Scheduled(uint256 indexed id, Kind indexed kind, address indexed target, uint256 amount, uint256 readyAt);
    event Executed(uint256 indexed id, Kind indexed kind, address indexed target, uint256 amount);
    event Cancelled(uint256 indexed id, address indexed by);
    event Paused(address indexed by);
    event Unpaused(address indexed by);

    error NotAdmin();
    error NotAdminNorGuardian();
    error BadConfig();
    error ZeroValue();
    error WindowCapExceeded(uint256 requested, uint256 available);
    error LifetimeCapExceeded(uint256 requested, uint256 available);
    error UnknownOperation(uint256 id);
    error NotReady(uint256 readyAt);
    error Expired(uint256 id);

    modifier onlyAdmin() {
        if (msg.sender != admin) revert NotAdmin();
        _;
    }

    modifier onlyAdminOrGuardian() {
        if (msg.sender != admin && msg.sender != guardian) revert NotAdminNorGuardian();
        _;
    }

    constructor(
        address token_,
        address admin_,
        address guardian_,
        uint256 windowCap_,
        uint256 lifetimeCap_,
        uint256 mintDelay_,
        uint256 migrationDelay_
    ) {
        if (
            token_.code.length == 0 || admin_ == address(0) || guardian_ == address(0) || guardian_ == admin_
                || windowCap_ == 0 || windowCap_ > lifetimeCap_ || mintDelay_ < MIN_MINT_DELAY
                || migrationDelay_ < MIN_MIGRATION_DELAY || migrationDelay_ < mintDelay_
        ) revert BadConfig();
        token = IBEZOwnable(token_);
        admin = admin_;
        guardian = guardian_;
        windowCap = windowCap_;
        lifetimeCap = lifetimeCap_;
        mintDelay = mintDelay_;
        migrationDelay = migrationDelay_;
        start = block.timestamp;
    }

    // ── Pausa ────────────────────────────────────────────────────────────────

    function pause() external onlyAdminOrGuardian {
        token.pause();
        emit Paused(msg.sender);
    }

    function unpause() external onlyAdmin {
        token.unpause();
        emit Unpaused(msg.sender);
    }

    // ── Anuncios ─────────────────────────────────────────────────────────────

    function scheduleMint(address to, uint256 amount) external onlyAdmin returns (uint256) {
        if (amount == 0) revert ZeroValue();
        if (amount > windowCap) revert WindowCapExceeded(amount, windowCap);
        if (amount > lifetimeCap - totalMinted) revert LifetimeCapExceeded(amount, lifetimeCap - totalMinted);
        return _schedule(Kind.Mint, to, amount, mintDelay);
    }

    function scheduleGuardian(address newGuardian) external onlyAdmin returns (uint256) {
        if (newGuardian == admin) revert BadConfig();
        return _schedule(Kind.Guardian, newGuardian, 0, mintDelay);
    }

    function scheduleMigration(address newOwner) external onlyAdmin returns (uint256) {
        return _schedule(Kind.Migration, newOwner, 0, migrationDelay);
    }

    /// El administrador cancela cualquiera; el guardián, emisiones y migraciones.
    function cancel(uint256 id) external onlyAdminOrGuardian {
        Kind kind = operations[id].kind;
        if (kind == Kind.None) revert UnknownOperation(id);
        if (kind == Kind.Guardian && msg.sender != admin) revert NotAdmin();
        delete operations[id];
        emit Cancelled(id, msg.sender);
    }

    // ── Ejecución ────────────────────────────────────────────────────────────

    function execute(uint256 id) external onlyAdmin {
        Operation memory op = operations[id];
        if (op.kind == Kind.None) revert UnknownOperation(id);
        if (block.timestamp < op.readyAt) revert NotReady(op.readyAt);
        if (block.timestamp > op.readyAt + GRACE) revert Expired(id);
        delete operations[id];
        emit Executed(id, op.kind, op.target, op.amount);

        if (op.kind == Kind.Mint) {
            uint256 window = currentWindow();
            uint256 room = windowCap - mintedInWindow[window];
            if (op.amount > room) revert WindowCapExceeded(op.amount, room);
            if (op.amount > lifetimeCap - totalMinted) {
                revert LifetimeCapExceeded(op.amount, lifetimeCap - totalMinted);
            }
            mintedInWindow[window] += op.amount;
            totalMinted += op.amount;
            token.mint(op.target, op.amount);
        } else if (op.kind == Kind.Guardian) {
            guardian = op.target;
        } else {
            token.transferOwnership(op.target);
        }
    }

    // ── Consulta ─────────────────────────────────────────────────────────────

    function currentWindow() public view returns (uint256) {
        return (block.timestamp - start) / WINDOW;
    }

    function isActive() external view returns (bool) {
        return token.owner() == address(this);
    }

    function _schedule(Kind kind, address target, uint256 amount, uint256 delay) private returns (uint256 id) {
        if (target == address(0)) revert ZeroValue();
        id = ++operationCount;
        uint64 readyAt = uint64(block.timestamp + delay);
        operations[id] = Operation(kind, target, amount, readyAt);
        emit Scheduled(id, kind, target, amount, readyAt);
    }
}
