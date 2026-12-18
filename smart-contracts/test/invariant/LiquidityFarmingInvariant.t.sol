// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "openzeppelin-contracts/contracts/token/ERC20/ERC20.sol";
import {LiquidityFarming} from "../../src/core/LiquidityFarming.sol";

contract LFMockToken is ERC20 {
    constructor(string memory n) ERC20(n, n) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

contract LiquidityFarmingHandler is Test {
    LiquidityFarming public farm;
    LFMockToken public bez;
    LFMockToken[] public lps;
    address public owner;
    address[] public actors;

    uint256 public constant FUNDING = 1_000_000 ether;

    // Ghost
    uint256 public ghost_claimed;
    uint256 public ghost_emergencyForfeited; // recompensas devengadas abandonadas con emergencyWithdraw
    uint256 public ghost_maxBezPerBlockSeen;
    uint256 public ghost_lockedWithdrawSucceeded;
    uint256 public ghost_principalLost; // retiros que devolvieron menos LP de lo pedido
    mapping(uint256 => uint256) public ghost_lastAcc;
    bool public ghost_accDecreased;

    constructor(LiquidityFarming _farm, LFMockToken _bez, LFMockToken[] memory _lps, address _owner) {
        farm = _farm;
        bez = _bez;
        owner = _owner;
        for (uint256 i; i < _lps.length; i++) {
            lps.push(_lps[i]);
        }
        for (uint256 i = 1; i <= 4; i++) {
            address a = address(uint160(0xF000 + i));
            actors.push(a);
            for (uint256 p; p < _lps.length; p++) {
                _lps[p].mint(a, 1_000_000 ether);
                vm.prank(a);
                _lps[p].approve(address(farm), type(uint256).max);
            }
        }
        ghost_maxBezPerBlockSeen = farm.bezPerBlock();
    }

    function actorsLength() external view returns (uint256) {
        return actors.length;
    }

    function lpsLength() external view returns (uint256) {
        return lps.length;
    }

    function _actor(uint256 s) internal view returns (address) {
        return actors[s % actors.length];
    }

    function _pid(uint256 s) internal view returns (uint256) {
        return s % lps.length;
    }

    function _trackAcc() internal {
        for (uint256 p; p < lps.length; p++) {
            (,,,, uint256 acc) = farm.poolInfo(p);
            if (acc < ghost_lastAcc[p]) ghost_accDecreased = true;
            ghost_lastAcc[p] = acc;
        }
    }

    function deposit(uint256 aSeed, uint256 pSeed, uint256 amount, uint256 lockDays) external {
        address a = _actor(aSeed);
        uint256 pid = _pid(pSeed);
        amount = bound(amount, 0, 50_000 ether);
        // Mezcla de los tramos de bloqueo, incluidos los límites exactos.
        uint256[8] memory tramos = [uint256(0), 6, 7, 30, 90, 180, 365, 400];
        lockDays = tramos[lockDays % 8];
        vm.prank(a);
        try farm.deposit(pid, amount, lockDays) {} catch {}
        _trackAcc();
    }

    function withdraw(uint256 aSeed, uint256 pSeed, uint256 amount) external {
        address a = _actor(aSeed);
        uint256 pid = _pid(pSeed);
        (uint128 staked,, uint64 lockEnd,,) = farm.userInfo(pid, a);
        amount = bound(amount, 0, staked);
        uint256 before = lps[pid].balanceOf(a);
        vm.prank(a);
        try farm.withdraw(pid, amount) {
            if (amount > 0 && lockEnd > 0 && block.timestamp < lockEnd) ghost_lockedWithdrawSucceeded++;
            if (lps[pid].balanceOf(a) != before + amount) ghost_principalLost++;
        } catch {}
        _trackAcc();
    }

    function claim(uint256 aSeed, uint256 pSeed) external {
        address a = _actor(aSeed);
        uint256 pid = _pid(pSeed);
        uint256 before = bez.balanceOf(a);
        vm.prank(a);
        farm.claim(pid);
        ghost_claimed += bez.balanceOf(a) - before;
        _trackAcc();
    }

    function emergencyWithdraw(uint256 aSeed, uint256 pSeed) external {
        address a = _actor(aSeed);
        uint256 pid = _pid(pSeed);
        (uint128 staked,,,,) = farm.userInfo(pid, a);
        if (staked == 0) return;
        ghost_emergencyForfeited += farm.pendingBez(pid, a);
        uint256 before = lps[pid].balanceOf(a);
        vm.prank(a);
        farm.emergencyWithdraw(pid);
        if (lps[pid].balanceOf(a) != before + staked) ghost_principalLost++;
        _trackAcc();
    }

    function setBezPerBlock(uint256 v) external {
        v = bound(v, 0, farm.MAX_BEZ_PER_BLOCK());
        vm.prank(owner);
        farm.setBezPerBlock(v);
        if (v > ghost_maxBezPerBlockSeen) ghost_maxBezPerBlockSeen = v;
        _trackAcc();
    }

    function advance(uint256 blocks, uint256 secs) external {
        blocks = bound(blocks, 1, 50_000);
        secs = bound(secs, 1, 120 days);
        vm.roll(block.number + blocks);
        vm.warp(block.timestamp + secs);
    }

    function donateLp(uint256 pSeed, uint256 amount) external {
        // Un tercero puede transferir LP directamente al contrato sin depositar.
        uint256 pid = _pid(pSeed);
        amount = bound(amount, 0, 10_000 ether);
        lps[pid].mint(address(farm), amount);
        ghost_donated[pid] += amount;
    }

    mapping(uint256 => uint256) public ghost_donated;
}

contract LiquidityFarmingInvariantTest is Test {
    LiquidityFarming internal farm;
    LiquidityFarmingHandler internal handler;
    LFMockToken internal bez;
    address internal owner = address(0x0A0A);
    uint256 internal startBlock;

    function setUp() public {
        vm.roll(1_000);
        vm.warp(1_700_000_000);
        bez = new LFMockToken("BEZ");
        startBlock = block.number;
        farm = new LiquidityFarming(IERC20(address(bez)), 1 ether, startBlock, owner);

        LFMockToken[] memory lps = new LFMockToken[](2);
        lps[0] = new LFMockToken("LP0");
        lps[1] = new LFMockToken("LP1");
        vm.startPrank(owner);
        farm.add(100, IERC20(address(lps[0])), false, true);
        farm.add(300, IERC20(address(lps[1])), false, true);
        vm.stopPrank();

        handler = new LiquidityFarmingHandler(farm, bez, lps, owner);
        bez.mint(address(farm), handler.FUNDING());
        targetContract(address(handler));
    }

    /// Los LP del contrato cubren siempre lo depositado por los usuarios (más donaciones).
    function invariant_lpSolvente() public view {
        uint256 nP = handler.lpsLength();
        uint256 nA = handler.actorsLength();
        for (uint256 p; p < nP; p++) {
            uint256 sum;
            for (uint256 i; i < nA; i++) {
                (uint128 amt,,,,) = farm.userInfo(p, handler.actors(i));
                sum += amt;
            }
            assertEq(handler.lps(p).balanceOf(address(farm)), sum + handler.ghost_donated(p));
        }
    }

    /// Nadie recupera menos LP de lo que pidió y nadie saca LP antes de que acabe el bloqueo.
    function invariant_principalIntacto() public view {
        assertEq(handler.ghost_principalLost(), 0, "retiro devolvio menos LP");
        assertEq(handler.ghost_lockedWithdrawSucceeded(), 0, "retiro con bloqueo activo");
    }

    /// Lo pagado en BEZ coincide con lo que ha salido del contrato.
    function invariant_bezContabilidad() public view {
        assertEq(bez.balanceOf(address(farm)) + handler.ghost_claimed(), handler.FUNDING());
    }

    /// Tope diario de emisión.
    function invariant_topeDiario() public view {
        assertLe(farm.epochDailyEmitted(), farm.DAILY_EMISSION_CAP());
    }

    /// accBezPerShare nunca baja.
    function invariant_accMonotono() public view {
        assertFalse(handler.ghost_accDecreased());
    }

    /// Estado de cada usuario coherente: rewardDebt no supera lo acumulado (si no, _accrue
    /// revertiría por underflow y el usuario quedaría bloqueado), multiplicador válido,
    /// y sin bloqueo cuando no hay depósito. pendingBez nunca revierte.
    function invariant_estadoUsuario() public view {
        uint256 nP = handler.lpsLength();
        uint256 nA = handler.actorsLength();
        for (uint256 p; p < nP; p++) {
            (,,,, uint256 acc) = farm.poolInfo(p);
            for (uint256 i; i < nA; i++) {
                address a = handler.actors(i);
                (uint128 amt, uint256 debt, uint64 lockEnd, uint64 mult,) = farm.userInfo(p, a);
                assertLe(debt, uint256(amt) * acc / 1e12, "rewardDebt > acumulado");
                assertTrue(
                    mult == 0 || mult == 100 || mult == 110 || mult == 125 || mult == 150 || mult == 200
                        || mult == 300,
                    "multiplicador invalido"
                );
                if (amt == 0) assertEq(lockEnd, 0, "bloqueo sin deposito");
                farm.pendingBez(p, a);
            }
        }
    }

    /// Lo prometido (cobrado + pendiente) nunca supera la emisión máxima posible con el
    /// multiplicador más alto (3x). Esta cota es la que garantiza el diseño actual.
    /// Lo abandonado con emergencyWithdraw NO se suma: como emergencyWithdraw no llama a
    /// updatePool, la parte aún no contabilizada del que sale se reparte entre los que quedan
    /// (comportamiento estándar MasterChef), así que sumarlo sería contarlo dos veces.
    function invariant_prometidoAcotado() public view {
        uint256 owed = handler.ghost_claimed();
        uint256 nP = handler.lpsLength();
        uint256 nA = handler.actorsLength();
        for (uint256 p; p < nP; p++) {
            for (uint256 i; i < nA; i++) {
                owed += farm.pendingBez(p, handler.actors(i));
            }
        }
        uint256 maxEmitted = (block.number - startBlock) * handler.ghost_maxBezPerBlockSeen();
        assertLe(owed, maxEmitted * 3 + 1e6, "promesas por encima de 3x la emision");
    }
}
