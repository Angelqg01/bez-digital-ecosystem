// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {
    HandoverHotWalletToSafe,
    IOwnableTarget,
    IRoleTarget,
    IAdminRegistryTarget,
    IFeeRecipientTarget,
    ISafeView
} from "../script/HandoverHotWalletToSafe.s.sol";

interface ISafeAdmin {
    function swapOwner(address prevOwner, address oldOwner, address newOwner) external;
    function changeThreshold(uint256 threshold) external;
    function nonce() external view returns (uint256);
    function getTransactionHash(address, uint256, bytes calldata, uint8, uint256, uint256, uint256, address, address, uint256)
        external view returns (bytes32);
    function approveHash(bytes32) external;
    function execTransaction(address, uint256, bytes calldata, uint8, uint256, uint256, uint256, address, address payable, bytes memory)
        external payable returns (bool);
}

interface IPausableTarget {
    function pause() external;
    function paused() external view returns (bool);
}

/// Ensayo del traspaso Hot Wallet -> Safe contra los contratos reales (fork de Polygon).
/// No envía nada a la red. Solo corre con POLYGON_FORK_URL; si no, queda como omitido.
contract HandoverHotWalletToSafeForkTest is Test {
    HandoverHotWalletToSafe script;
    address hot;
    address safe;
    address constant SENTINEL = address(1);
    // Propietarias del Safe que permanecen, en orden ascendente (lo exige execTransaction).
    address constant OWNER_A = 0x89c23890c742d710265dD61be789C71dC8999b12;
    address constant OWNER_B = 0xC0ec3b1fCb7Dc0c764371919837C13b58cDc330A;
    address nueva = makeAddr("wallet-de-firma-nueva");
    address atacante = makeAddr("atacante");

    function setUp() public {
        string memory url = vm.envOr("POLYGON_FORK_URL", string(""));
        if (bytes(url).length == 0) {
            vm.skip(true);
            return;
        }
        vm.createSelectFork(url);
        script = new HandoverHotWalletToSafe();
        hot = script.HOT_WALLET();
        safe = script.SAFE();
    }

    /// Deja el Safe como exige el script, partiendo del estado real que haya hoy.
    function _prepararSafe() internal {
        vm.startPrank(safe);
        if (ISafeView(safe).isOwner(hot)) ISafeAdmin(safe).swapOwner(SENTINEL, hot, nueva);
        if (ISafeView(safe).getThreshold() < 2) ISafeAdmin(safe).changeThreshold(2);
        vm.stopPrank();
    }

    function test_revierteConUmbral1() public {
        vm.prank(safe);
        ISafeAdmin(safe).changeThreshold(1);
        vm.expectRevert(bytes("el Safe sigue con umbral 1"));
        script.run();
    }

    function test_revierteSiLaHotSigueEnElSafe() public {
        if (!ISafeView(safe).isOwner(hot)) vm.skip(true);
        vm.prank(safe);
        ISafeAdmin(safe).changeThreshold(2);
        vm.expectRevert(bytes("la Hot Wallet sigue siendo propietaria del Safe"));
        script.run();
        assertEq(IOwnableTarget(script.MARKETPLACE()).owner(), hot, "no debe cambiar nada");
    }

    function test_traspasoCompletoYRepetible() public {
        _prepararSafe();
        script.run();
        script.verify();
        script.run(); // segunda pasada: no hace nada y no revierte
        script.verify();
    }

    function test_ataque_laHotYaNoPuedeActuar() public {
        _prepararSafe();
        script.run();

        address[5] memory ownables = script.ownableTargets();
        for (uint256 i; i < ownables.length; ++i) {
            vm.prank(hot);
            vm.expectRevert();
            IOwnableTarget(ownables[i]).transferOwnership(atacante);
        }
        address[3] memory roleTargets = [script.GOVERNANCE(), script.QUALITY_ESCROW(), script.LIQUIDITY_FARMING()];
        bytes32 adminRole = script.ADMIN_ROLE();
        for (uint256 i; i < roleTargets.length; ++i) {
            vm.prank(hot);
            vm.expectRevert();
            IRoleTarget(roleTargets[i]).grantRole(adminRole, atacante);
            vm.prank(hot);
            vm.expectRevert();
            IPausableTarget(roleTargets[i]).pause();
        }
        address offers = script.NFT_OFFERS();
        vm.prank(hot);
        vm.expectRevert();
        IFeeRecipientTarget(offers).updateFeeRecipient(atacante);
    }

    function test_elSafeOperaConDosFirmasYNoConUna() public {
        _prepararSafe();
        script.run();
        address registry = script.ADMIN_REGISTRY();
        bytes memory data = abi.encodeCall(IAdminRegistryTarget.removeAdmin, (hot));

        bytes32 h = ISafeAdmin(safe).getTransactionHash(
            registry, 0, data, 0, 0, 0, 0, address(0), address(0), ISafeAdmin(safe).nonce()
        );
        vm.prank(OWNER_A);
        ISafeAdmin(safe).approveHash(h);

        vm.prank(OWNER_A);
        vm.expectRevert();
        ISafeAdmin(safe).execTransaction(registry, 0, data, 0, 0, 0, 0, address(0), payable(address(0)), _sig(OWNER_A));
        assertTrue(IAdminRegistryTarget(registry).isAdmin(hot));

        vm.prank(OWNER_B);
        ISafeAdmin(safe).approveHash(h);
        vm.prank(OWNER_B);
        ISafeAdmin(safe).execTransaction(
            registry, 0, data, 0, 0, 0, 0, address(0), payable(address(0)), bytes.concat(_sig(OWNER_A), _sig(OWNER_B))
        );
        assertFalse(IAdminRegistryTarget(registry).isAdmin(hot));

        address factory = script.RWA_FACTORY_ACTIVOS();
        vm.prank(safe);
        IPausableTarget(factory).pause();
        assertTrue(IPausableTarget(factory).paused());
    }

    /// Firma «pre-validada» de Safe: r = propietaria, s = 0, v = 1.
    function _sig(address owner) private pure returns (bytes memory) {
        return abi.encodePacked(bytes32(uint256(uint160(owner))), bytes32(0), uint8(1));
    }
}
