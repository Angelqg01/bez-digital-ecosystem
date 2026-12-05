// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {BEZEmissionController as C} from "../src/tokens/BEZEmissionController.sol";
import {DeployBEZEmissionController as D} from "../script/DeployBEZEmissionController.s.sol";
import {BEZReplica} from "./BEZEmissionController.t.sol";

/// Topes fijados en el script de despliegue (2026-12-05) contra la réplica del BEZ de Polygon.
contract DeployBEZEmissionControllerTest is Test {
    address constant BEZ = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;
    address constant SAFE = 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3;
    address constant HOT_WALLET = 0x52Df82920CBAE522880dD7657e43d1A754eD044E;
    uint256 constant OFERTA = 3_000_000_000 ether;

    D script;
    address guardian = makeAddr("guardian");
    uint256 now_ = 1_000_000;

    function setUp() public {
        vm.warp(now_);
        // El BEZ real en su dirección, con el Safe como owner y la oferta actual.
        deployCodeTo("BEZEmissionController.t.sol:BEZReplica", abi.encode(SAFE), BEZ);
        script = new D();
    }

    function test_topesFijados() public view {
        assertEq(script.WINDOW_CAP(), 30_000_000 ether);
        assertEq(script.LIFETIME_CAP(), 300_000_000 ether);
        assertEq(script.MINT_DELAY(), 72 hours);
        assertEq(script.MIGRATION_DELAY(), 60 days);
        // 1 % de la oferta por ventana, 10 % acumulado; por encima de los mínimos del contrato.
        assertEq(script.WINDOW_CAP() * 100, OFERTA);
        assertEq(script.LIFETIME_CAP() * 10, OFERTA);
        assertGe(script.MINT_DELAY(), 48 hours);
        assertGe(script.MIGRATION_DELAY(), 30 days);
    }

    function test_elScriptDespliegaConLosTopes() public {
        C ctl = script.deploy(guardian);
        assertEq(ctl.windowCap(), 30_000_000 ether);
        assertEq(ctl.lifetimeCap(), 300_000_000 ether);
        assertEq(ctl.mintDelay(), 72 hours);
        assertEq(ctl.migrationDelay(), 60 days);
        assertEq(ctl.admin(), SAFE);
        assertEq(ctl.guardian(), guardian);
    }

    /// Ataque: con el controlador activo, ni una clave del Safe emite más del 1 % por ventana
    /// ni antes de 72 h, y la emisión acumulada se detiene en el 10 %.
    function test_ataque_emisionAcotada() public {
        C ctl = script.deploy(guardian);
        vm.prank(SAFE);
        BEZReplica(BEZ).transferOwnership(address(ctl));

        vm.prank(SAFE);
        vm.expectRevert();
        BEZReplica(BEZ).mint(SAFE, 1);

        vm.prank(SAFE);
        vm.expectRevert(abi.encodeWithSelector(C.WindowCapExceeded.selector, 30_000_001 ether, 30_000_000 ether));
        ctl.scheduleMint(SAFE, 30_000_001 ether);

        vm.prank(SAFE);
        uint256 id = ctl.scheduleMint(SAFE, 30_000_000 ether);
        vm.warp(now_ + 72 hours - 1);
        vm.prank(SAFE);
        vm.expectRevert();
        ctl.execute(id);

        // Diez ventanas al máximo agotan el tope acumulado. Ventana i: anuncio al inicio, emisión a las 72 h.
        for (uint256 i = 0; i < 10; i++) {
            uint256 inicio = now_ + i * 30 days;
            if (i > 0) {
                vm.warp(inicio);
                vm.prank(SAFE);
                id = ctl.scheduleMint(SAFE, 30_000_000 ether);
            }
            vm.warp(inicio + 72 hours);
            vm.prank(SAFE);
            ctl.execute(id);
            if (i == 9) break;
            // Segunda emisión en la misma ventana: no cabe.
            vm.prank(SAFE);
            uint256 extra = ctl.scheduleMint(SAFE, 1);
            vm.warp(inicio + 144 hours);
            vm.prank(SAFE);
            vm.expectRevert(abi.encodeWithSelector(C.WindowCapExceeded.selector, 1, 0));
            ctl.execute(extra);
        }
        assertEq(ctl.totalMinted(), 300_000_000 ether);
        assertEq(BEZReplica(BEZ).totalSupply(), 3_300_000_000 ether);
        vm.prank(SAFE);
        vm.expectRevert(abi.encodeWithSelector(C.LifetimeCapExceeded.selector, 1, 0));
        ctl.scheduleMint(SAFE, 1);
    }

    function test_fallo_guardianNoPuedeSerSafeNiPropietariaNiPaymaster() public {
        vm.expectRevert(bytes("guardian no valido"));
        script.deploy(HOT_WALLET);
        vm.expectRevert(bytes("guardian no valido"));
        script.deploy(SAFE);
        address[3] memory otras = [
            0x89c23890c742d710265dD61be789C71dC8999b12,
            0xC0ec3b1fCb7Dc0c764371919837C13b58cDc330A,
            0x80b8E2bff10623C65e3a000a3EC649b6767A5c7C
        ];
        for (uint256 i = 0; i < otras.length; i++) {
            vm.expectRevert(bytes("guardian no valido"));
            script.deploy(otras[i]);
        }
    }
}
