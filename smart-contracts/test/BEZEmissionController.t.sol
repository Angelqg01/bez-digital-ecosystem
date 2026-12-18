// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {ERC20Burnable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import {ERC20Pausable} from "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {BEZEmissionController as C} from "../src/tokens/BEZEmissionController.sol";

/// Réplica de las funciones relevantes del BEZCoin verificado en Polygon.
contract BEZReplica is ERC20, ERC20Burnable, ERC20Pausable, Ownable {
    constructor(address o) ERC20("BeZhas", "BEZ") Ownable(o) { _mint(o, 3_000_000_000 ether); }
    function pause() public onlyOwner { _pause(); }
    function unpause() public onlyOwner { _unpause(); }
    function mint(address to, uint256 amount) public onlyOwner { _mint(to, amount); }
    function _update(address f, address t, uint256 v) internal override(ERC20, ERC20Pausable) { super._update(f, t, v); }
}

contract BEZEmissionControllerTest is Test {
    BEZReplica bez;
    C ctl;
    address safe = makeAddr("safe");
    address guardian = makeAddr("guardian");
    address dest = makeAddr("dest");
    address atacante = makeAddr("atacante");

    uint256 constant WCAP = 1_000_000 ether;
    uint256 constant LCAP = 2_500_000 ether;
    uint256 constant DELAY = 48 hours;
    uint256 constant MDELAY = 30 days;
    // Reloj explícito: con via_ir no se debe releer block.timestamp tras vm.warp.
    uint256 now_ = 1_000_000;

    function setUp() public {
        vm.warp(now_);
        bez = new BEZReplica(safe);
        ctl = new C(address(bez), safe, guardian, WCAP, LCAP, DELAY, MDELAY);
        vm.prank(safe);
        bez.transferOwnership(address(ctl));
    }

    function _pasan(uint256 s) internal {
        now_ += s;
        vm.warp(now_);
    }

    function _anunciar(uint256 amount) internal returns (uint256 id) {
        vm.prank(safe);
        id = ctl.scheduleMint(dest, amount);
    }

    function _ejecutar(uint256 id) internal {
        vm.prank(safe);
        ctl.execute(id);
    }

    function test_emisionTrasElRetardo() public {
        uint256 id = _anunciar(500 ether);
        vm.prank(safe);
        vm.expectRevert();
        ctl.execute(id);
        _pasan(DELAY);
        _ejecutar(id);
        assertEq(bez.balanceOf(dest), 500 ether);
        assertEq(ctl.totalMinted(), 500 ether);
        assertTrue(ctl.isActive());
    }

    function test_ataque_nadieMasEmiteNiElSafeDirectamente() public {
        vm.prank(safe);
        vm.expectRevert();
        bez.mint(safe, 1);
        vm.prank(atacante);
        vm.expectRevert(C.NotAdmin.selector);
        ctl.scheduleMint(atacante, 1);
        vm.prank(guardian);
        vm.expectRevert(C.NotAdmin.selector);
        ctl.scheduleMint(guardian, 1);
        uint256 id = _anunciar(1 ether);
        _pasan(DELAY);
        vm.prank(atacante);
        vm.expectRevert(C.NotAdmin.selector);
        ctl.execute(id);
    }

    function test_ataque_noSeEjecutaDosVecesNiCaducada() public {
        uint256 id = _anunciar(1 ether);
        uint256 id2 = _anunciar(1 ether);
        _pasan(DELAY);
        _ejecutar(id);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.UnknownOperation.selector, id));
        ctl.execute(id);
        _pasan(ctl.GRACE() + 1);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.Expired.selector, id2));
        ctl.execute(id2);
    }

    function test_topePorVentanaAunqueSeAcumulenAnuncios() public {
        uint256 a = _anunciar(600_000 ether);
        uint256 b = _anunciar(600_000 ether);
        _pasan(DELAY);
        _ejecutar(a);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.WindowCapExceeded.selector, 600_000 ether, 400_000 ether));
        ctl.execute(b);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.WindowCapExceeded.selector, WCAP + 1, WCAP));
        ctl.scheduleMint(dest, WCAP + 1);
    }

    function test_topeAcumuladoYQuemarNoDevuelveCupo() public {
        for (uint256 i; i < 2; ++i) {
            uint256 id = _anunciar(WCAP);
            _pasan(DELAY);
            _ejecutar(id);
            _pasan(ctl.WINDOW());
        }
        vm.prank(dest);
        bez.burn(2_000_000 ether);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.LifetimeCapExceeded.selector, 600_000 ether, 500_000 ether));
        ctl.scheduleMint(dest, 600_000 ether);
    }

    function test_guardianPausaYSoloElAdminReanuda() public {
        vm.prank(guardian);
        ctl.pause();
        assertTrue(bez.paused());
        vm.prank(guardian);
        vm.expectRevert(C.NotAdmin.selector);
        ctl.unpause();
        vm.prank(atacante);
        vm.expectRevert(C.NotAdminNorGuardian.selector);
        ctl.pause();
        vm.prank(safe);
        ctl.unpause();
        assertFalse(bez.paused());
    }

    function test_pausadoNoSeEmite() public {
        uint256 id = _anunciar(1 ether);
        _pasan(DELAY);
        vm.prank(guardian);
        ctl.pause();
        vm.prank(safe);
        vm.expectRevert();
        ctl.execute(id);
        assertEq(ctl.totalMinted(), 0, "un fallo no consume cupo");
    }

    function test_guardianVetaEmisionYMigracion() public {
        uint256 id = _anunciar(1 ether);
        vm.prank(safe);
        uint256 m = ctl.scheduleMigration(atacante);
        vm.startPrank(guardian);
        ctl.cancel(id);
        ctl.cancel(m);
        vm.stopPrank();
        _pasan(MDELAY);
        vm.prank(safe);
        vm.expectRevert(abi.encodeWithSelector(C.UnknownOperation.selector, m));
        ctl.execute(m);
        assertEq(bez.owner(), address(ctl));
    }

    function test_ataque_cambiarGuardianLlevaRetardoYNoLoVetaElSaliente() public {
        vm.prank(safe);
        uint256 g = ctl.scheduleGuardian(atacante);
        assertEq(ctl.guardian(), guardian);
        vm.prank(guardian);
        vm.expectRevert(C.NotAdmin.selector);
        ctl.cancel(g);
        _pasan(DELAY);
        _ejecutar(g);
        assertEq(ctl.guardian(), atacante);
    }

    function test_migracionSoloTrasTreintaDias() public {
        vm.prank(safe);
        uint256 m = ctl.scheduleMigration(safe);
        _pasan(MDELAY - 1);
        vm.prank(safe);
        vm.expectRevert();
        ctl.execute(m);
        _pasan(1);
        _ejecutar(m);
        assertEq(bez.owner(), safe);
        assertFalse(ctl.isActive());
    }

    function test_configuracionInsegura() public {
        vm.expectRevert(C.BadConfig.selector);
        new C(address(bez), safe, guardian, WCAP, LCAP, 1 hours, MDELAY);
        vm.expectRevert(C.BadConfig.selector);
        new C(address(bez), safe, guardian, WCAP, LCAP, DELAY, 7 days);
        vm.expectRevert(C.BadConfig.selector);
        new C(address(bez), safe, safe, WCAP, LCAP, DELAY, MDELAY);
        vm.expectRevert(C.BadConfig.selector);
        new C(address(bez), safe, guardian, LCAP + 1, LCAP, DELAY, MDELAY);
        vm.expectRevert(C.BadConfig.selector);
        new C(atacante, safe, guardian, WCAP, LCAP, DELAY, MDELAY);
    }

    function testFuzz_nuncaSuperaElTopeAcumulado(uint96[8] calldata importes, uint32[8] calldata esperas) public {
        for (uint256 i; i < 8; ++i) {
            uint256 amount = bound(importes[i], 1, WCAP);
            vm.prank(safe);
            try ctl.scheduleMint(dest, amount) returns (uint256 id) {
                _pasan(DELAY + bound(esperas[i], 0, 13 days));
                vm.prank(safe);
                try ctl.execute(id) {} catch {}
            } catch {}
        }
        assertLe(ctl.totalMinted(), LCAP);
        assertEq(bez.balanceOf(dest), ctl.totalMinted());
    }
}
