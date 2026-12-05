// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";

interface IOwnableTarget {
    function owner() external view returns (address);
    function transferOwnership(address newOwner) external;
}

interface IRoleTarget {
    function hasRole(bytes32 role, address account) external view returns (bool);
    function grantRole(bytes32 role, address account) external;
    function renounceRole(bytes32 role, address callerConfirmation) external;
}

interface IAdminRegistryTarget {
    function isAdmin(address account) external view returns (bool);
    function addAdmin(address account) external;
    function removeAdmin(address account) external;
}

interface IFeeRecipientTarget {
    function feeRecipient() external view returns (address);
    function updateFeeRecipient(address newRecipient) external;
}

interface ISafeView {
    function getThreshold() external view returns (uint256);
    function isOwner(address owner) external view returns (bool);
}

/**
 * @title HandoverHotWalletToSafe
 * @notice Pasa al Safe todo el control que la Hot Wallet tiene en Polygon: `owner()` de
 *         cinco contratos, los roles de otros tres, el cobro de NFTOffers y el alta en
 *         BeZhasAdminRegistry. No mueve fondos.
 *
 * Condiciones (si no se cumplen, revierte sin enviar nada):
 *   - chainId 137;
 *   - el Safe tiene umbral >= 2;
 *   - la Hot Wallet ya NO es propietaria del Safe
 *     (ensayo: script/ensayo-safe-propietarias.sh).
 * Antes de lanzarlo de verdad, ejecutar al menos una transacción del Safe con el umbral
 * nuevo: demuestra que dos claves firman. La renuncia de roles no se puede deshacer
 * desde la Hot Wallet.
 *
 * Simulación:  forge script script/HandoverHotWalletToSafe.s.sol --rpc-url $POLYGON_RPC_URL
 * Real:        ... --account <keystore de la Hot Wallet> --broadcast --slow
 *              (--slow: cada transacción espera a la anterior).
 *
 * Es repetible: lo ya traspasado se salta. Queda UNA transacción para el Safe:
 * BeZhasAdminRegistry.removeAdmin(HotWallet) — el contrato no deja que un admin se
 * quite a sí mismo. El script imprime su calldata.
 */
contract HandoverHotWalletToSafe is Script {
    address public constant HOT_WALLET = 0x52Df82920CBAE522880dD7657e43d1A754eD044E;
    address public constant SAFE = 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3;

    address public constant NFT_OFFERS = 0x0C9Bf667b838f6d466619ddb90a08d6c9A64d0A4;
    address public constant MARKETPLACE = 0x1c061A896E0ac9C046A93eaf475c45ED5Bd8A1fE;
    address public constant ADMIN_REGISTRY = 0xfCe2F7dcf1786d1606b9b858E9ba04dA499F1e3C;
    address public constant RWA_FACTORY_ACTIVOS = 0xa7e6656eFA45EB59ca247aa15F883330692C0d9A;
    address public constant RWA_FACTORY_INDUSTRIAL = 0x5F999157aF1DEfBf4E7e1b8021850b49e458CCc0;

    address public constant GOVERNANCE = 0x304Fd77f64C03482edcec0923f0Cd4A066a305F3;
    address public constant QUALITY_ESCROW = 0x3088573c025F197A886b97440761990c9A9e83C9;
    address public constant LIQUIDITY_FARMING = 0x4C5330B45FEa670d5ffEAD418E74dB7EA5ECdD26;

    bytes32 public constant DEFAULT_ADMIN_ROLE = bytes32(0);
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant PROPOSER_ROLE = keccak256("PROPOSER_ROLE");
    bytes32 public constant ARBITRATOR_ROLE = keccak256("ARBITRATOR_ROLE");

    function run() external {
        preflight();

        vm.startBroadcast(HOT_WALLET);
        // Dependen de ser owner: van antes de transferir la propiedad.
        if (IOwnableTarget(NFT_OFFERS).owner() == HOT_WALLET) {
            if (IFeeRecipientTarget(NFT_OFFERS).feeRecipient() != SAFE) {
                IFeeRecipientTarget(NFT_OFFERS).updateFeeRecipient(SAFE);
            }
        }
        if (IOwnableTarget(ADMIN_REGISTRY).owner() == HOT_WALLET) {
            if (!IAdminRegistryTarget(ADMIN_REGISTRY).isAdmin(SAFE)) {
                IAdminRegistryTarget(ADMIN_REGISTRY).addAdmin(SAFE);
            }
        }

        address[5] memory ownables = ownableTargets();
        for (uint256 i; i < ownables.length; ++i) {
            _transferOwnership(ownables[i]);
        }

        _moveRoles(GOVERNANCE, ADMIN_ROLE, PROPOSER_ROLE);
        _moveRoles(QUALITY_ESCROW, ADMIN_ROLE, ARBITRATOR_ROLE);
        _moveRoles(LIQUIDITY_FARMING, ADMIN_ROLE, bytes32(0));
        vm.stopBroadcast();

        verify();
        _printSafeFollowUp();
    }

    function ownableTargets() public pure returns (address[5] memory) {
        return [NFT_OFFERS, MARKETPLACE, ADMIN_REGISTRY, RWA_FACTORY_ACTIVOS, RWA_FACTORY_INDUSTRIAL];
    }

    function preflight() public view {
        require(block.chainid == 137, "solo Polygon (137)");
        require(SAFE.code.length > 0, "el Safe no tiene codigo");
        require(ISafeView(SAFE).getThreshold() >= 2, "el Safe sigue con umbral 1");
        require(!ISafeView(SAFE).isOwner(HOT_WALLET), "la Hot Wallet sigue siendo propietaria del Safe");
    }

    /// Comprueba el estado final. Revierte si queda algo en manos de la Hot Wallet
    /// (salvo su alta en AdminRegistry, que solo puede quitar el Safe).
    function verify() public view {
        address[5] memory ownables = ownableTargets();
        for (uint256 i; i < ownables.length; ++i) {
            require(IOwnableTarget(ownables[i]).owner() == SAFE, "owner sin traspasar");
        }
        require(IFeeRecipientTarget(NFT_OFFERS).feeRecipient() == SAFE, "cobro de NFTOffers sin traspasar");
        require(IAdminRegistryTarget(ADMIN_REGISTRY).isAdmin(SAFE), "el Safe no es admin del registro");

        address[3] memory roleTargets = [GOVERNANCE, QUALITY_ESCROW, LIQUIDITY_FARMING];
        bytes32[4] memory roles = [DEFAULT_ADMIN_ROLE, ADMIN_ROLE, PROPOSER_ROLE, ARBITRATOR_ROLE];
        for (uint256 i; i < roleTargets.length; ++i) {
            require(IRoleTarget(roleTargets[i]).hasRole(DEFAULT_ADMIN_ROLE, SAFE), "el Safe no administra roles");
            require(IRoleTarget(roleTargets[i]).hasRole(ADMIN_ROLE, SAFE), "el Safe no tiene ADMIN_ROLE");
            for (uint256 j; j < roles.length; ++j) {
                require(!IRoleTarget(roleTargets[i]).hasRole(roles[j], HOT_WALLET), "la Hot Wallet conserva un rol");
            }
        }
        require(IRoleTarget(GOVERNANCE).hasRole(PROPOSER_ROLE, SAFE), "el Safe no puede proponer");
        require(IRoleTarget(QUALITY_ESCROW).hasRole(ARBITRATOR_ROLE, SAFE), "el Safe no puede arbitrar");
    }

    function _transferOwnership(address target) private {
        address current = IOwnableTarget(target).owner();
        if (current == SAFE) return;
        require(current == HOT_WALLET, "owner inesperado: revisar antes de seguir");
        IOwnableTarget(target).transferOwnership(SAFE);
    }

    /// Concede al Safe, comprueba y solo entonces renuncia. DEFAULT_ADMIN, el último.
    function _moveRoles(address target, bytes32 first, bytes32 second) private {
        bytes32[3] memory roles = [first, second, DEFAULT_ADMIN_ROLE];
        bool hasSecond = second != bytes32(0);
        for (uint256 i; i < roles.length; ++i) {
            if (i == 1 && !hasSecond) continue;
            if (!IRoleTarget(target).hasRole(roles[i], SAFE)) {
                IRoleTarget(target).grantRole(roles[i], SAFE);
            }
            require(IRoleTarget(target).hasRole(roles[i], SAFE), "concesion al Safe fallida");
        }
        for (uint256 i; i < roles.length; ++i) {
            if (i == 1 && !hasSecond) continue;
            if (IRoleTarget(target).hasRole(roles[i], HOT_WALLET)) {
                IRoleTarget(target).renounceRole(roles[i], HOT_WALLET);
            }
        }
    }

    function _printSafeFollowUp() private view {
        if (!IAdminRegistryTarget(ADMIN_REGISTRY).isAdmin(HOT_WALLET)) return;
        console.log("Pendiente para el Safe -> destino:", ADMIN_REGISTRY);
        console.logBytes(abi.encodeCall(IAdminRegistryTarget.removeAdmin, (HOT_WALLET)));
    }
}
