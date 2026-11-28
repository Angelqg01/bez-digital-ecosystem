// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import {Script, console} from "forge-std/Script.sol";
import {Paymaster} from "../src/wallet/Paymaster.sol";

/**
 * @title DeployPaymasterSec10
 * @notice Despliega SOLO el Paymaster corregido (SEC-10). Por ahora usa BEZ-Coin V1 de Polygon
 *         (0xEcBa873B…11A8) como token, por decisión de la propietaria (2026-11-28).
 *
 * SIMULACIÓN (no envía nada):
 *   PAYMASTER_ADMIN=0x... forge script script/DeployPaymasterSec10.s.sol \
 *     --fork-url https://polygon-bor-rpc.publicnode.com --sender 0x<deployer>
 *
 * DESPLIEGUE REAL en Polygon (137): exige confirmación explícita de la propietaria.
 *   PAYMASTER_ADMIN=0x<Safe o wallet de la propietaria> CONFIRM_MAINNET=SEC10 \
 *   forge script script/DeployPaymasterSec10.s.sol --rpc-url polygon --broadcast \
 *     --account <keystore> (o --ledger)   [--verify]
 *
 * Variables:
 *   PAYMASTER_ADMIN   obligatorio en 137: owner del Paymaster y gasTreasury inicial.
 *   BEZ_TOKEN         opcional; en 137 por defecto BEZ-Coin V1.
 *   CONFIRM_MAINNET   en 137 debe valer "SEC10" para poder emitir transacciones.
 *
 * Tras desplegar: el owner añade los relayers (addRelayer) y cada empresa se registra,
 * deposita y activa sus targets. Copiar la dirección a deployments/137.json (sección "wallet").
 */
contract DeployPaymasterSec10 is Script {
    address constant BEZ_POLYGON_V1 = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;

    function run() external returns (Paymaster paymaster) {
        address bez = vm.envOr("BEZ_TOKEN", block.chainid == 137 ? BEZ_POLYGON_V1 : address(0));
        require(bez != address(0), "BEZ_TOKEN obligatorio fuera de Polygon");
        require(bez.code.length > 0, "BEZ_TOKEN sin codigo en esta red");

        address admin = vm.envOr("PAYMASTER_ADMIN", address(0));
        if (block.chainid == 137) {
            require(admin != address(0), "PAYMASTER_ADMIN obligatorio en Polygon");
            require(
                keccak256(bytes(vm.envOr("CONFIRM_MAINNET", string("")))) == keccak256("SEC10"),
                "Falta CONFIRM_MAINNET=SEC10"
            );
        }

        vm.startBroadcast();
        if (admin == address(0)) admin = msg.sender;
        paymaster = new Paymaster(bez, admin);
        vm.stopBroadcast();

        require(address(paymaster.bezToken()) == bez, "token incorrecto");
        require(paymaster.owner() == admin, "owner incorrecto");
        require(paymaster.gasTreasury() == admin, "tesoreria incorrecta");
        require(paymaster.totalEnterpriseBalances() == 0, "saldo inicial no nulo");

        console.log("Red (chainId)   :", block.chainid);
        console.log("BEZ token       :", bez);
        console.log("Paymaster       :", address(paymaster));
        console.log("Owner/tesoreria :", admin);
    }
}
