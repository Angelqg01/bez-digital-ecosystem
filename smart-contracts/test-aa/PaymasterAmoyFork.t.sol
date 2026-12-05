// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

import {EntryPoint} from "account-abstraction/core/EntryPoint.sol";
import {PaymasterEntryPointTest} from "./PaymasterEntryPoint.t.sol";

/// Ensayo de F2 en Amoy sin enviar nada: las pruebas de PaymasterEntryPointTest contra el EntryPoint v0.8 REAL
/// desplegado en Amoy (80002), en un fork local. Se saltan si no hay RPC:
///   AMOY_FORK_RPC=https://polygon-amoy-bor-rpc.publicnode.com FOUNDRY_PROFILE=aa forge test --match-contract PaymasterAmoyFork
/// En Amoy no hay BEZ: la bóveda se prueba con el token simulado de la suite base.
contract PaymasterAmoyForkTest is PaymasterEntryPointTest {
    address constant ENTRYPOINT_V08 = 0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108;

    function _deployEntryPoint() internal override returns (EntryPoint) {
        string memory rpc = vm.envOr("AMOY_FORK_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        require(block.chainid == 80002, "el RPC no es Amoy");
        require(ENTRYPOINT_V08.code.length > 0, "el EntryPoint v0.8 no existe en Amoy");
        return EntryPoint(payable(ENTRYPOINT_V08));
    }
}
