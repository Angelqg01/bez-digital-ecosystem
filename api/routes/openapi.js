'use strict';

/** GET /api/openapi.json — OpenAPI 3.1 del Gateway, el MCP y el ERP (services/openapi/gateway.js). */
const { Router } = require('express');
const { documento } = require('../services/openapi/gateway');

const router = Router();
let cache = null;

router.get('/openapi.json', (_req, res) => {
    cache = cache || documento();
    res.set('Cache-Control', 'public, max-age=300');
    res.json(cache);
});

module.exports = router;
