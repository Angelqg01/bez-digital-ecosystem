-- 091_energy_markets.sql
--
-- País de cada planta. El P2P sólo funciona en países abiertos (config/energy-markets.js)
-- y con el país verificado por un administrador: el declarado por el titular no basta.

ALTER TABLE vpp_nodes ADD COLUMN IF NOT EXISTS country CHAR(2);
ALTER TABLE vpp_nodes ADD COLUMN IF NOT EXISTS country_verified_at TIMESTAMPTZ;
