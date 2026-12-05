// SPDX-License-Identifier: MIT
// Compatible with OpenZeppelin Contracts ^5.0.0
pragma solidity ^0.8.20; // Versión estable y ampliamente aceptada por CEX

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/ERC20Burnable.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/ERC20Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/extensions/ERC20Permit.sol";
import "@openzeppelin/contracts/access/Ownable.sol";

/// @custom:security-contact info.angelqg@gmail.com
contract BEZCoin is ERC20, ERC20Burnable, ERC20Pausable, Ownable, ERC20Permit {
    
    // DEFINICIÓN DE SUMINISTRO: 3,000 Millones de Tokens (con 18 decimales)
    // Usamos notación científica (3000 * 10^6 * 10^18) para máxima precisión y legibilidad.
    uint256 private constant TOTAL_SUPPLY = 3_000_000_000 * 10**18;

    constructor(address initialOwner)
        ERC20("BEZ-Coin", "BEZ")
        Ownable(initialOwner)
        ERC20Permit("BEZ-Coin")
    {
        // El suministro se acuña DIRECTAMENTE a la Wallet Multisig (initialOwner).
        // Esto cumple con la distribución inicial sin intermediarios inseguros.
        _mint(initialOwner, TOTAL_SUPPLY);
    }

    // --- FUNCIONES DE GOBERNANZA Y SEGURIDAD ---
    // Estas funciones solo pueden ser ejecutadas por la Multisig (Owner).

    // Permite detener transacciones en caso de hackeo (Requisito de Seguridad CEX)
    function pause() public onlyOwner {
        _pause();
    }

    // Reactiva el token una vez solucionada la amenaza
    function unpause() public onlyOwner {
        _unpause();
    }

    // Permite acuñar más tokens en el futuro (ej. recompensas de staking).
    // CRÍTICO: Al estar bajo 'onlyOwner', solo la DAO/Multisig puede aprobar esto,
    // protegiendo contra la inflación descontrolada.
    function mint(address to, uint256 amount) public onlyOwner {
        _mint(to, amount);
    }

    // Override requerido por Solidity para manejar la lógica de Pausable
    function _update(address from, address to, uint256 value)
        internal
        override(ERC20, ERC20Pausable)
    {
        super._update(from, to, value);
    }
}