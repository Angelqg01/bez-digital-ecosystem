// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Paymaster} from "../src/wallet/Paymaster.sol";

/// Prueba el Paymaster corregido contra el BEZ-Coin V1 real (fork de Polygon).
/// Solo corre si POLYGON_FORK_URL está definido.
contract PaymasterSec10ForkTest is Test {
    address constant BEZ = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;
    address admin = makeAddr("admin");
    address relayer = makeAddr("relayer");
    address empresa = makeAddr("empresa");
    address target = makeAddr("target");
    address usuario = makeAddr("usuario");
    Paymaster pm;
    bool forked;

    function setUp() public {
        string memory url = vm.envOr("POLYGON_FORK_URL", string(""));
        if (bytes(url).length == 0) return;
        vm.createSelectFork(url);
        forked = true;
        pm = new Paymaster(BEZ, admin);
        vm.prank(admin);
        pm.addRelayer(relayer);
        deal(BEZ, empresa, 1_000 ether);
    }

    function test_flujoCompletoConBezV1() public {
        if (!forked) return;
        vm.startPrank(empresa);
        pm.registerEnterprise(500 ether, 10 ether);
        IERC20(BEZ).approve(address(pm), 100 ether);
        pm.deposit(100 ether);
        pm.addUser(usuario);
        pm.whitelistContract(target);
        vm.stopPrank();
        assertEq(pm.totalEnterpriseBalances(), 100 ether);

        vm.prank(relayer);
        pm.sponsorGas(empresa, usuario, target, 3 ether);
        assertEq(IERC20(BEZ).balanceOf(admin), 3 ether, "la tesoreria recibe el gas");
        assertEq(pm.totalEnterpriseBalances(), 97 ether);
        assertEq(IERC20(BEZ).balanceOf(address(pm)), 97 ether, "invariante");

        vm.prank(empresa);
        pm.withdraw(97 ether);
        assertEq(IERC20(BEZ).balanceOf(address(pm)), 0);
        assertEq(IERC20(BEZ).balanceOf(empresa), 997 ether);
    }
}
