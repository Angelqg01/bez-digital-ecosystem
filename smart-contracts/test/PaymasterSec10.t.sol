// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Test} from "forge-std/Test.sol";
import {Paymaster} from "../src/wallet/Paymaster.sol";
import {ERC20} from "openzeppelin-contracts/contracts/token/ERC20/ERC20.sol";
import {Ownable} from "openzeppelin-contracts/contracts/access/Ownable.sol";

contract Sec10Token is ERC20 {
    constructor(string memory n) ERC20(n, n) {}
    function mint(address to, uint256 amount) external { _mint(to, amount); }
}

/// SEC-10: sponsorGas dejaba los BEZ patrocinados atrapados para siempre en el contrato.
contract PaymasterSec10Test is Test {
    Paymaster pm;
    Sec10Token bez;
    address admin = makeAddr("admin");
    address treasury = makeAddr("treasury");
    address enterprise = makeAddr("enterprise");
    address user1 = makeAddr("user1");
    address relayer = makeAddr("relayer");
    address target = makeAddr("target");

    uint256 constant DAILY = 100 ether;
    uint256 constant MAX_TX = 10 ether;

    function setUp() public {
        vm.warp(1_700_000_000); // marca de tiempo realista: el bug del día sólo se ve lejos de t=1
        bez = new Sec10Token("BEZ");
        pm = new Paymaster(address(bez), admin);
        vm.prank(admin);
        pm.addRelayer(relayer);

        bez.mint(enterprise, 10_000 ether);
        vm.startPrank(enterprise);
        pm.registerEnterprise(DAILY, MAX_TX);
        pm.addUser(user1);
        pm.whitelistContract(target);
        bez.approve(address(pm), type(uint256).max);
        pm.deposit(5_000 ether);
        vm.stopPrank();
    }

    function _sponsor(address t, uint256 amount) internal {
        vm.prank(relayer);
        pm.sponsorGas(enterprise, user1, t, amount);
    }

    // ─── Los fondos salen del contrato ───────────────────────────────

    function test_SponsorGas_TransfersToTreasury_NotTrapped() public {
        uint256 adminBefore = bez.balanceOf(admin);
        _sponsor(target, 5 ether);
        assertEq(bez.balanceOf(admin) - adminBefore, 5 ether, unicode"la tesorería inicial es el admin");
        assertEq(pm.getEnterpriseBalance(enterprise), 4_995 ether);
        assertEq(bez.balanceOf(address(pm)), pm.totalEnterpriseBalances(), "nada queda atrapado");
    }

    function test_FullCycle_ContractEndsEmpty() public {
        vm.prank(admin);
        pm.setGasTreasury(treasury);
        _sponsor(target, 5 ether);
        vm.prank(enterprise);
        pm.withdraw(4_995 ether);
        assertEq(bez.balanceOf(address(pm)), 0, "antes quedaban 5 BEZ sin salida posible");
        assertEq(bez.balanceOf(treasury), 5 ether);
        assertEq(pm.totalEnterpriseBalances(), 0);
    }

    // ─── Tesorería ───────────────────────────────────────────────────

    function test_SetGasTreasury_OnlyOwner_NonZero() public {
        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        pm.setGasTreasury(relayer);

        vm.prank(admin);
        vm.expectRevert("PM: zero treasury");
        pm.setGasTreasury(address(0));

        vm.prank(admin);
        pm.setGasTreasury(treasury);
        assertEq(pm.gasTreasury(), treasury);
    }

    // ─── target == 0 ya no se salta la whitelist ─────────────────────

    function test_ZeroTarget_RevertsByDefault() public {
        vm.prank(relayer);
        vm.expectRevert("PM: target required");
        pm.sponsorGas(enterprise, user1, address(0), 1 ether);
    }

    function test_ZeroTarget_AllowedOnlyIfEnterpriseOptsIn() public {
        vm.prank(enterprise);
        pm.setAllowAnyTarget(true);
        _sponsor(address(0), 1 ether);
        assertEq(pm.getEnterpriseBalance(enterprise), 4_999 ether);

        vm.prank(enterprise);
        pm.setAllowAnyTarget(false);
        vm.prank(relayer);
        vm.expectRevert("PM: target required");
        pm.sponsorGas(enterprise, user1, address(0), 1 ether);
    }

    function test_NonWhitelistedTarget_StillReverts() public {
        vm.prank(relayer);
        vm.expectRevert("PM: contract not whitelisted");
        pm.sponsorGas(enterprise, user1, makeAddr("otro"), 1 ether);
    }

    // ─── rescueTokens ────────────────────────────────────────────────

    function test_Rescue_CannotTouchEnterpriseBalances() public {
        assertEq(pm.rescuableBez(), 0);
        vm.prank(admin);
        vm.expectRevert("PM: exceeds rescuable");
        pm.rescueTokens(address(bez), admin, 1);
    }

    function test_Rescue_OnlyTheExcessOfBez() public {
        bez.mint(address(pm), 7 ether); // enviado por error, fuera de deposit()
        assertEq(pm.rescuableBez(), 7 ether);

        vm.prank(admin);
        vm.expectRevert("PM: exceeds rescuable");
        pm.rescueTokens(address(bez), treasury, 7 ether + 1);

        vm.prank(admin);
        pm.rescueTokens(address(bez), treasury, 7 ether);
        assertEq(bez.balanceOf(treasury), 7 ether);
        assertEq(bez.balanceOf(address(pm)), pm.totalEnterpriseBalances());
        assertEq(pm.getEnterpriseBalance(enterprise), 5_000 ether, "el saldo de la empresa no se toca");
    }

    function test_Rescue_OtherTokensFully_OnlyOwner() public {
        Sec10Token otro = new Sec10Token("OTRO");
        otro.mint(address(pm), 3 ether);

        vm.prank(relayer);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, relayer));
        pm.rescueTokens(address(otro), relayer, 3 ether);

        vm.prank(admin);
        vm.expectRevert("PM: zero recipient");
        pm.rescueTokens(address(otro), address(0), 3 ether);

        vm.prank(admin);
        pm.rescueTokens(address(otro), treasury, 3 ether);
        assertEq(otro.balanceOf(treasury), 3 ether);
    }

    // ─── Límite diario con marcas de tiempo reales ───────────────────

    function test_RemainingDaily_CorrectWithRealTimestamps() public {
        assertEq(pm.getEnterpriseRemainingDaily(enterprise), DAILY);
        _sponsor(target, 5 ether);
        assertEq(pm.getEnterpriseRemainingDaily(enterprise), DAILY - 5 ether, unicode"antes devolvía siempre el límite");
        vm.warp(block.timestamp + 1 days);
        assertEq(pm.getEnterpriseRemainingDaily(enterprise), DAILY);
    }

    function test_RemainingDaily_RightAfterRegister() public {
        // Registro y primer patrocinio el mismo día: el gasto cuenta contra el límite.
        address e2 = makeAddr("e2");
        bez.mint(e2, 100 ether);
        vm.startPrank(e2);
        pm.registerEnterprise(20 ether, MAX_TX);
        pm.addUser(user1);
        pm.whitelistContract(target);
        bez.approve(address(pm), type(uint256).max);
        pm.deposit(100 ether);
        vm.stopPrank();
        vm.startPrank(relayer);
        pm.sponsorGas(e2, user1, target, 10 ether);
        pm.sponsorGas(e2, user1, target, 10 ether);
        vm.expectRevert("PM: daily limit exceeded");
        pm.sponsorGas(e2, user1, target, 1);
        vm.stopPrank();
        assertEq(pm.getEnterpriseRemainingDaily(e2), 0);
    }
}

// ─── Invariante: lo que hay en el contrato cubre exactamente lo que se debe ───

contract Sec10Handler is Test {
    Paymaster public pm;
    Sec10Token public bez;
    address public relayer;
    address public target;
    address[] public ents;
    address public user1;
    uint256 public ghostDonated;

    constructor(Paymaster _pm, Sec10Token _bez, address _relayer, address _target, address _user, address[] memory _ents) {
        pm = _pm; bez = _bez; relayer = _relayer; target = _target; user1 = _user; ents = _ents;
    }

    function _ent(uint256 seed) internal view returns (address) { return ents[seed % ents.length]; }

    function deposit(uint256 seed, uint256 amount) external {
        address e = _ent(seed);
        amount = bound(amount, 1, 1_000 ether);
        bez.mint(e, amount);
        vm.prank(e);
        pm.deposit(amount);
    }

    function withdraw(uint256 seed, uint256 amount) external {
        address e = _ent(seed);
        amount = bound(amount, 0, pm.getEnterpriseBalance(e));
        vm.prank(e);
        pm.withdraw(amount);
    }

    function sponsor(uint256 seed, uint256 amount) external {
        address e = _ent(seed);
        uint256 cap = pm.getEnterpriseBalance(e);
        if (cap > 10 ether) cap = 10 ether;
        if (cap == 0) return;
        amount = bound(amount, 1, cap);
        vm.prank(relayer);
        try pm.sponsorGas(e, user1, target, amount) {} catch {} // el límite diario puede revertir
    }

    function donate(uint256 amount) external {
        amount = bound(amount, 0, 100 ether);
        bez.mint(address(pm), amount);
        ghostDonated += amount;
    }

    function nextDay() external { vm.warp(block.timestamp + 1 days); }

    function sumBalances() external view returns (uint256 s) {
        for (uint256 i; i < ents.length; i++) s += pm.getEnterpriseBalance(ents[i]);
    }
}

contract PaymasterSec10InvariantTest is Test {
    Paymaster pm;
    Sec10Token bez;
    Sec10Handler handler;

    function setUp() public {
        vm.warp(1_700_000_000);
        address admin = makeAddr("admin");
        address relayer = makeAddr("relayer");
        address target = makeAddr("target");
        address user1 = makeAddr("user1");
        bez = new Sec10Token("BEZ");
        pm = new Paymaster(address(bez), admin);
        vm.prank(admin);
        pm.addRelayer(relayer);

        address[] memory ents = new address[](3);
        for (uint256 i; i < 3; i++) {
            ents[i] = makeAddr(string(abi.encodePacked("ent", vm.toString(i))));
            vm.startPrank(ents[i]);
            pm.registerEnterprise(50 ether, 10 ether);
            pm.addUser(user1);
            pm.whitelistContract(target);
            bez.approve(address(pm), type(uint256).max);
            vm.stopPrank();
        }
        handler = new Sec10Handler(pm, bez, relayer, target, user1, ents);
        targetContract(address(handler));
    }

    function invariant_TotalMatchesSumOfBalances() public view {
        assertEq(pm.totalEnterpriseBalances(), handler.sumBalances());
    }

    function invariant_HeldEqualsOwedPlusDonations() public view {
        assertEq(bez.balanceOf(address(pm)), pm.totalEnterpriseBalances() + handler.ghostDonated());
        assertEq(pm.rescuableBez(), handler.ghostDonated());
    }
}
