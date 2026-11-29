// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {BEZCoinV2} from "../../src/tokens/BEZCoinV2.sol";

/**
 * Invariantes de BEZCoinV2.
 *
 * Semántica a respetar: burn/burnFrom/bridgeBurn NO destruyen tokens, los envían a
 * `treasuryWallet`. Por eso totalSupply solo puede subir (mint) y nunca bajar.
 */
contract BEZCoinV2Handler is Test {
    BEZCoinV2 public bez;
    address public admin;
    address public minter;
    address public bridge;

    address[] public actors;

    // Ghost
    uint256 public ghost_minted;
    uint256 public ghost_sentToTreasury; // vía burn / burnFrom / bridgeBurn
    uint256 public ghost_treasuryChanges;
    uint256 public ghost_maxSupplySeen;
    bool public ghost_supplyDecreased;

    constructor(BEZCoinV2 _bez, address _admin, address _minter, address _bridge) {
        bez = _bez;
        admin = _admin;
        minter = _minter;
        bridge = _bridge;
        actors.push(_admin);
        for (uint256 i = 1; i <= 5; i++) {
            actors.push(address(uint160(0xB000 + i)));
        }
        ghost_maxSupplySeen = bez.totalSupply();
    }

    function actorsLength() external view returns (uint256) {
        return actors.length;
    }

    function _actor(uint256 seed) internal view returns (address) {
        return actors[seed % actors.length];
    }

    function _trackSupply() internal {
        uint256 s = bez.totalSupply();
        if (s < ghost_maxSupplySeen) ghost_supplyDecreased = true;
        if (s > ghost_maxSupplySeen) ghost_maxSupplySeen = s;
    }

    function mint(uint256 toSeed, uint256 amount) external {
        address to = _actor(toSeed);
        uint256 room = bez.MAX_SUPPLY() - bez.totalSupply();
        // A veces intentamos pasarnos del tope para comprobar que revierte.
        amount = bound(amount, 0, room + 1_000 ether);
        vm.prank(minter);
        try bez.mint(to, amount) {
            assertLe(amount, room, "mint por encima del tope no revirtio");
            ghost_minted += amount;
        } catch {}
        _trackSupply();
    }

    function transfer(uint256 fromSeed, uint256 toSeed, uint256 amount) external {
        address from = _actor(fromSeed);
        address to = _actor(toSeed);
        amount = bound(amount, 0, bez.balanceOf(from));
        vm.prank(from);
        bez.transfer(to, amount);
        _trackSupply();
    }

    function approveAndTransferFrom(uint256 ownerSeed, uint256 spenderSeed, uint256 toSeed, uint256 amount)
        external
    {
        address owner_ = _actor(ownerSeed);
        address spender = _actor(spenderSeed);
        address to = _actor(toSeed);
        amount = bound(amount, 0, bez.balanceOf(owner_));
        vm.prank(owner_);
        bez.approve(spender, amount);
        vm.prank(spender);
        bez.transferFrom(owner_, to, amount);
        _trackSupply();
    }

    function burn(uint256 fromSeed, uint256 amount) external {
        address from = _actor(fromSeed);
        amount = bound(amount, 0, bez.balanceOf(from));
        address treasury = bez.treasuryWallet();
        uint256 tBefore = bez.balanceOf(treasury);
        uint256 supplyBefore = bez.totalSupply();
        vm.prank(from);
        bez.burn(amount);
        assertEq(bez.totalSupply(), supplyBefore, "burn cambio totalSupply");
        if (from != treasury) {
            assertEq(bez.balanceOf(treasury), tBefore + amount, "burn no llego a tesoreria");
        }
        ghost_sentToTreasury += amount;
        _trackSupply();
    }

    function burnFrom(uint256 ownerSeed, uint256 spenderSeed, uint256 amount, uint256 allowance_) external {
        address owner_ = _actor(ownerSeed);
        address spender = _actor(spenderSeed);
        amount = bound(amount, 0, bez.balanceOf(owner_));
        allowance_ = bound(allowance_, 0, amount * 2 + 1);
        vm.prank(owner_);
        bez.approve(spender, allowance_);
        uint256 supplyBefore = bez.totalSupply();
        vm.prank(spender);
        try bez.burnFrom(owner_, amount) {
            assertLe(amount, allowance_, "burnFrom sin allowance suficiente no revirtio");
            assertEq(bez.allowance(owner_, spender), allowance_ == type(uint256).max ? allowance_ : allowance_ - amount);
            ghost_sentToTreasury += amount;
        } catch {
            assertGt(amount, allowance_, "burnFrom revirtio con allowance suficiente");
        }
        assertEq(bez.totalSupply(), supplyBefore, "burnFrom cambio totalSupply");
        _trackSupply();
    }

    function bridgeBurn(uint256 fromSeed, uint256 amount) external {
        address from = _actor(fromSeed);
        amount = bound(amount, 0, bez.balanceOf(from));
        uint256 supplyBefore = bez.totalSupply();
        vm.prank(bridge);
        bez.bridgeBurn(from, amount);
        assertEq(bez.totalSupply(), supplyBefore, "bridgeBurn cambio totalSupply");
        ghost_sentToTreasury += amount;
        _trackSupply();
    }

    function unauthorizedMint(uint256 callerSeed, uint256 amount) external {
        address caller = _actor(callerSeed);
        if (caller == admin || caller == minter) return;
        amount = bound(amount, 1, 1_000 ether);
        vm.prank(caller);
        vm.expectRevert();
        bez.mint(caller, amount);
    }

    function unauthorizedBridgeBurn(uint256 callerSeed, uint256 victimSeed) external {
        address caller = _actor(callerSeed);
        if (caller == bridge) return;
        address victim = _actor(victimSeed);
        uint256 bal = bez.balanceOf(victim);
        if (bal == 0) return;
        vm.prank(caller);
        vm.expectRevert();
        bez.bridgeBurn(victim, bal);
    }

    function setTreasury(uint256 seed) external {
        address t = _actor(seed);
        vm.prank(admin);
        bez.setTreasuryWallet(t);
        ghost_treasuryChanges++;
    }

    function delegate(uint256 fromSeed, uint256 toSeed) external {
        address from = _actor(fromSeed);
        address to = _actor(toSeed);
        vm.prank(from);
        bez.delegate(to);
    }

    function warp(uint256 secs) external {
        secs = bound(secs, 1, 30 days);
        vm.warp(block.timestamp + secs);
        vm.roll(block.number + 1);
    }
}

contract BEZCoinV2InvariantTest is Test {
    BEZCoinV2 internal bez;
    BEZCoinV2Handler internal handler;
    address internal admin = address(0xA11CE);
    address internal minter = address(0xB0B);
    address internal bridgeAddr = address(0xB71D6E);

    uint256 internal constant INITIAL = 3_000_000_000 ether;

    function setUp() public {
        vm.warp(1_700_000_000);
        bez = new BEZCoinV2(admin);
        handler = new BEZCoinV2Handler(bez, admin, minter, bridgeAddr);
        vm.startPrank(admin);
        bez.grantRole(bez.MINTER_ROLE(), minter);
        bez.grantRole(bez.BRIDGE_ROLE(), bridgeAddr);
        vm.stopPrank();
        targetContract(address(handler));
    }

    /// totalSupply nunca supera el tope duro.
    function invariant_supplyBajoTope() public view {
        assertLe(bez.totalSupply(), bez.MAX_SUPPLY());
    }

    /// totalSupply = preminado + todo lo minteado; burn/bridgeBurn no lo reducen.
    function invariant_supplyCuadraConMinteado() public view {
        assertEq(bez.totalSupply(), INITIAL + handler.ghost_minted());
        assertFalse(handler.ghost_supplyDecreased(), "totalSupply bajo en algun momento");
    }

    /// Ningún token sale del conjunto de actores: la suma de saldos es el supply.
    function invariant_sumaSaldosIgualSupply() public view {
        uint256 sum;
        uint256 n = handler.actorsLength();
        for (uint256 i; i < n; i++) {
            sum += bez.balanceOf(handler.actors(i));
        }
        assertEq(sum, bez.totalSupply());
    }

    /// Votos: suma de votos delegados = suma de saldos de quien ha delegado, y nunca > supply.
    function invariant_votosCuadran() public view {
        uint256 n = handler.actorsLength();
        uint256 sumVotes;
        uint256 sumDelegatedBalances;
        for (uint256 i; i < n; i++) {
            address a = handler.actors(i);
            sumVotes += bez.getVotes(a);
            if (bez.delegates(a) != address(0)) sumDelegatedBalances += bez.balanceOf(a);
        }
        assertEq(sumVotes, sumDelegatedBalances);
        assertLe(sumVotes, bez.totalSupply());
    }

    /// El checkpoint de supply total de ERC20Votes sigue al supply real.
    function invariant_checkpointSupply() public view {
        if (block.timestamp > 1_700_000_000) {
            // getPastTotalSupply exige un instante pasado
            assertLe(bez.getPastTotalSupply(block.timestamp - 1), bez.totalSupply());
        }
    }

    /// La tesorería siempre es una dirección válida.
    function invariant_tesoreriaNoCero() public view {
        assertTrue(bez.treasuryWallet() != address(0));
    }
}
