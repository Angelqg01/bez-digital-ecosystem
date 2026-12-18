import { describe, it, expect } from 'vitest';
import { esInterna, esRepositorio, getPublico } from '../middleware/destinos.js';

describe('destinos de las peticiones salientes', () => {
    it('reconoce las redes internas, también la de metadatos', () => {
        for (const ip of ['127.0.0.1', '10.1.2.3', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1']) expect(esInterna(ip)).toBe(true);
        expect(esInterna('8.8.8.8')).toBe(false);
    });

    it('rechaza URLs internas o sin https', async () => {
        for (const url of ['http://bezhas.com', 'https://127.0.0.1/', 'https://[::1]/', 'https://localhost/']) {
            await expect(getPublico(url)).rejects.toThrow();
        }
    });

    it('sólo admite propietario/nombre como repositorio', () => {
        expect(esRepositorio('Angelqg01/bez-digital-ecosystem')).toBe(true);
        for (const malo of ['a/..', '../user', 'a/b/c', 'a/b?x=1', 'a/b#c', 5]) expect(esRepositorio(malo)).toBe(false);
    });
});
