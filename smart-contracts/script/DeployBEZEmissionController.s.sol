// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {BEZEmissionController, IBEZOwnable} from "../src/tokens/BEZEmissionController.sol";

/**
 * @notice Despliega BEZEmissionController. NO cede la propiedad del token: eso es una
 *         transacción aparte del Safe, y solo tras la auditoría externa.
 *
 * Variables (todas obligatorias; son decisiones de tokenomics, sin valor por defecto):
 *   EMISSION_GUARDIAN        quien puede pausar y vetar. Ni el Safe ni la Hot Wallet.
 *   EMISSION_WINDOW_CAP      máximo emitible por ventana de 30 días, en BEZ enteros.
 *   EMISSION_LIFETIME_CAP    máximo acumulado, en BEZ enteros.
 *   EMISSION_MINT_DELAY      segundos (>= 172800).
 *   EMISSION_MIGRATION_DELAY segundos (>= 2592000).
 *   EMISSION_AUDIT_REF       en Polygon, referencia del informe de auditoría.
 */
contract DeployBEZEmissionController is Script {
    address constant BEZ = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;
    address constant SAFE = 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3;
    address constant HOT_WALLET = 0x52Df82920CBAE522880dD7657e43d1A754eD044E;

    function run() external returns (BEZEmissionController controller) {
        address guardian = vm.envAddress("EMISSION_GUARDIAN");
        require(guardian != HOT_WALLET && guardian != SAFE, "guardian no valido");
        if (block.chainid == 137) {
            require(bytes(vm.envOr("EMISSION_AUDIT_REF", string(""))).length > 0, "falta la auditoria externa");
        }

        uint256 windowCap = vm.envUint("EMISSION_WINDOW_CAP") * 1 ether;
        uint256 lifetimeCap = vm.envUint("EMISSION_LIFETIME_CAP") * 1 ether;

        vm.startBroadcast();
        controller = new BEZEmissionController(
            BEZ, SAFE, guardian, windowCap, lifetimeCap,
            vm.envUint("EMISSION_MINT_DELAY"), vm.envUint("EMISSION_MIGRATION_DELAY")
        );
        vm.stopBroadcast();

        console.log("BEZEmissionController:", address(controller));
        console.log("Transaccion del Safe para activarlo -> destino:", BEZ);
        console.logBytes(abi.encodeCall(IBEZOwnable.transferOwnership, (address(controller))));
    }
}
