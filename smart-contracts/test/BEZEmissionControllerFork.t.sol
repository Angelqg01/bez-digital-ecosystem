// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {BEZEmissionController as C, IBEZOwnable} from "../src/tokens/BEZEmissionController.sol";

/// Controlador contra el BEZ-Coin real (fork de Polygon). Solo con POLYGON_FORK_URL.
/// Las cifras de los topes son de prueba, no una propuesta de tokenomics.
contract BEZEmissionControllerForkTest is Test {
    address constant BEZ = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;
    address constant SAFE = 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3;

    function test_cicloCompletoSobreElTokenReal() public {
        string memory url = vm.envOr("POLYGON_FORK_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(url);
        address guardian = makeAddr("guardian");
        address dest = makeAddr("dest");
        uint256 t = block.timestamp;
        C ctl = new C(BEZ, SAFE, guardian, 1_000 ether, 5_000 ether, 48 hours, 30 days);

        vm.prank(SAFE);
        IBEZOwnable(BEZ).transferOwnership(address(ctl));
        assertTrue(ctl.isActive());

        vm.prank(SAFE);
        vm.expectRevert();
        IBEZOwnable(BEZ).mint(SAFE, 1);

        vm.prank(SAFE);
        uint256 id = ctl.scheduleMint(dest, 1_000 ether);
        vm.warp(t + 48 hours);
        vm.prank(SAFE);
        ctl.execute(id);
        assertEq(IERC20(BEZ).balanceOf(dest), 1_000 ether);

        vm.prank(guardian);
        ctl.pause();
        vm.prank(dest);
        vm.expectRevert();
        IERC20(BEZ).transfer(SAFE, 1);
        vm.prank(SAFE);
        ctl.unpause();

        vm.prank(SAFE);
        uint256 m = ctl.scheduleMigration(SAFE);
        vm.warp(t + 48 hours + 30 days);
        vm.prank(SAFE);
        ctl.execute(m);
        assertEq(IBEZOwnable(BEZ).owner(), SAFE);
    }
}
