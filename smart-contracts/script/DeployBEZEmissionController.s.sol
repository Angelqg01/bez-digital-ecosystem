// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {BEZEmissionController, IBEZOwnable} from "../src/tokens/BEZEmissionController.sol";

/**
 * @notice Despliega BEZEmissionController. NO cede la propiedad del token: eso es una
 *         transacción aparte del Safe, y solo tras la auditoría externa.
 *
 * Topes fijados el 2026-12-05 (fase 4, escenario E4). Son inmutables en el contrato: cambiarlos
 * exige desplegar otro controlador y migrar la propiedad con `migrationDelay`.
 *
 *   WINDOW_CAP       30.000.000 BEZ por ventana de 30 días = 1 % de la oferta (3.000 M).
 *                    Dilución máxima por ventana: 0,99 %. A caballo entre dos ventanas, hasta 60 M
 *                    seguidos (1,96 %).
 *   LIFETIME_CAP     300.000.000 BEZ acumulados = 10 % de la oferta. Oferta máxima: 3.300 M.
 *   MINT_DELAY       72 h entre anuncio y emisión (el mínimo del contrato es 48 h): un fin de semana
 *                    no basta para emitir sin que el guardián lo vea.
 *   MIGRATION_DELAY  60 días para sacar la propiedad del controlador, la única vía que levanta los topes.
 *
 * Variables:
 *   EMISSION_GUARDIAN   quien puede pausar y vetar: la dirección de la clave KMS
 *                       keyRings/bezhas-emission/cryptoKeys/emission-guardian
 *                       (`deploy/gcp/17-guardian-emision.sh direccion`). Ni el Safe ni sus propietarias
 *                       ni el firmante del paymaster: el script lo rechaza.
 *   EMISSION_AUDIT_REF  en Polygon, referencia del informe de auditoría.
 */
contract DeployBEZEmissionController is Script {
    address constant BEZ = 0xEcBa873B534C54DE2B62acDE232ADCa4369f11A8;
    address constant SAFE = 0x3EfC42095E8503d41Ad8001328FC23388E00e8a3;
    address constant HOT_WALLET = 0x52Df82920CBAE522880dD7657e43d1A754eD044E;
    address constant TREASURY_EOA = 0x89c23890c742d710265dD61be789C71dC8999b12;
    address constant SAFE_OWNER_3 = 0xC0ec3b1fCb7Dc0c764371919837C13b58cDc330A;
    address constant PAYMASTER_SIGNER = 0x80b8E2bff10623C65e3a000a3EC649b6767A5c7C;

    uint256 public constant WINDOW_CAP = 30_000_000 ether;
    uint256 public constant LIFETIME_CAP = 300_000_000 ether;
    uint256 public constant MINT_DELAY = 72 hours;
    uint256 public constant MIGRATION_DELAY = 60 days;

    function run() external returns (BEZEmissionController) {
        return deploy(vm.envAddress("EMISSION_GUARDIAN"));
    }

    function deploy(address guardian) public returns (BEZEmissionController controller) {
        require(
            guardian != HOT_WALLET && guardian != SAFE && guardian != TREASURY_EOA && guardian != SAFE_OWNER_3
                && guardian != PAYMASTER_SIGNER,
            "guardian no valido"
        );
        if (block.chainid == 137) {
            require(bytes(vm.envOr("EMISSION_AUDIT_REF", string(""))).length > 0, "falta la auditoria externa");
        }

        vm.startBroadcast();
        controller =
            new BEZEmissionController(BEZ, SAFE, guardian, WINDOW_CAP, LIFETIME_CAP, MINT_DELAY, MIGRATION_DELAY);
        vm.stopBroadcast();

        console.log("BEZEmissionController:", address(controller));
        console.log("Transaccion del Safe para activarlo -> destino:", BEZ);
        console.logBytes(abi.encodeCall(IBEZOwnable.transferOwnership, (address(controller))));
    }
}
