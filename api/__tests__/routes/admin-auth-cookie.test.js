/**
 * Opciones de la cookie de sesión del panel (routes/admin-auth.js, adminCookieOptions).
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-para-admin-auth-cookie';

describe('cookie de sesión del panel', () => {
    const { adminCookieOptions } = require('../../routes/admin-auth');

    test('SameSite=Strict, httpOnly y caducidad de 2 h', () => {
        const o = adminCookieOptions();
        expect(o.sameSite).toBe('strict');
        expect(o.httpOnly).toBe(true);
        expect(o.path).toBe('/');
        expect(o.maxAge).toBe(2 * 60 * 60 * 1000);
    });

    test('secure solo en producción', () => {
        const prev = process.env.NODE_ENV;
        try {
            process.env.NODE_ENV = 'production';
            expect(adminCookieOptions().secure).toBe(true);
            process.env.NODE_ENV = 'development';
            expect(adminCookieOptions().secure).toBe(false);
        } finally {
            process.env.NODE_ENV = prev;
        }
    });
});
