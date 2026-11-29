// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {IERC20} from "openzeppelin-contracts/contracts/token/ERC20/IERC20.sol";
import {ERC20} from "openzeppelin-contracts/contracts/token/ERC20/ERC20.sol";
import {LiquidityFarming} from "../../src/core/LiquidityFarming.sol";

contract LFOverflowToken is ERC20 {
    constructor(string memory n) ERC20(n, n) {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/**
 * Regresión del hallazgo de invariantes (2026-11-29): `rewardDebt` se guardaba como uint128
 * con un cast que TRUNCABA en silencio. Con 1 wei de LP en una pool nueva, accBezPerShare se
 * disparaba; el siguiente depósito calculaba amount*acc/1e12 > 2^128, el rewardDebt se cortaba
 * y `_accrue` asignaba una recompensa astronómica, cobrable hasta vaciar el contrato (25k BEZ
 * al día por el tope diario). Ahora rewardDebt es uint256.
 */
contract LiquidityFarmingRewardDebtOverflowTest is Test {
    LiquidityFarming farm;
    LFOverflowToken bez;
    LFOverflowToken lp;
    address owner = address(0x0A0A);
    address attacker = address(0xBAD);

    function setUp() public {
        vm.roll(1_000);
        bez = new LFOverflowToken("BEZ");
        lp = new LFOverflowToken("LP");
        farm = new LiquidityFarming(IERC20(address(bez)), 1 ether, block.number, owner);
        vm.prank(owner);
        farm.add(100, IERC20(address(lp)), false, true);
        bez.mint(address(farm), 1_000_000 ether);
        lp.mint(attacker, 10 ether);
        vm.prank(attacker);
        lp.approve(address(farm), type(uint256).max);
    }

    function test_rewardDebtNoSeTrunca_conPoolCasiVacia() public {
        // 1) Pool recién creada: 1 wei de LP.
        vm.prank(attacker);
        farm.deposit(0, 1, 0);
        // 2) ~1h (1800 bloques). Con lpSupply = 1 wei, acc crece ~1e30 por bloque.
        vm.roll(block.number + 1_800);
        // 3) Depósito de 1 LP: amount*acc/1e12 ≈ 1.8e39 > 2^128. Antes truncaba rewardDebt.
        vm.prank(attacker);
        farm.deposit(0, 1 ether, 0);

        // Lo debido no puede superar lo emitido en el periodo (1800 BEZ, multiplicador 1x).
        uint256 owed = farm.pendingBez(0, attacker);
        assertLe(owed, 1_800 ether, "recompensa por encima de la emision");

        vm.prank(attacker);
        farm.claim(0);
        assertLe(bez.balanceOf(attacker), 1_800 ether, "cobro por encima de la emision");

        // Un día después, con 1 LP como única liquidez, cobra la emisión real del día como mucho.
        vm.roll(block.number + 43_200);
        vm.prank(attacker);
        farm.claim(0);
        assertLe(bez.balanceOf(attacker), 45_000 ether + 1);
    }

    function testFuzz_rewardDebtSinTruncar(uint256 seedAmount, uint256 blocks, uint256 bigAmount) public {
        seedAmount = bound(seedAmount, 1, 1e6);
        blocks = bound(blocks, 1, 500_000);
        bigAmount = bound(bigAmount, 1, 9 ether);
        vm.prank(attacker);
        farm.deposit(0, seedAmount, 0);
        vm.roll(block.number + blocks);
        vm.prank(attacker);
        farm.deposit(0, bigAmount, 0);
        assertLe(farm.pendingBez(0, attacker), blocks * 1 ether + 1);
    }
}
