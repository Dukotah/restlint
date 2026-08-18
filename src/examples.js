// Built-in examples loadable in one click. Pure data, no DOM.
export const EXAMPLES = {
  clean: {
    label: 'Clean API',
    text: [
      'GET /users',
      'POST /users',
      'GET /users/{id}',
      'PATCH /users/{id}',
      'DELETE /users/{id}',
      'GET /users/{id}/orders',
      'GET /orders',
      'POST /orders',
      'GET /orders/{id}'
    ].join('\n')
  },
  messy: {
    label: 'Messy API',
    text: [
      'GET /getAllUsers',
      'POST /users/create',
      'GET /user/{id}',
      'GET /users',
      'DELETE /deleteUser/{id}',
      'GET /USERS/{id}/Orders',
      'GET /v1/products',
      'GET /categories.json',
      'GET /findUserByEmail?id=42',
      'POST /searchProducts',
      'GET /orgs/{oid}/teams/{tid}/projects/{pid}/tasks/{tid}/comments'
    ].join('\n')
  },
  mixed: {
    label: 'Mixed styles',
    text: [
      'GET /user-profiles',
      'GET /order-items',
      'GET /billing-plans',
      'GET /shippingAddresses',
      'GET /payment_methods',
      'GET /users/',
      'GET /orders'
    ].join('\n')
  },
  openapi: {
    label: 'OpenAPI paste',
    text: JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'Demo', version: '1.0.0' },
      paths: {
        '/getUsers': { get: { summary: 'List users' } },
        '/users/{id}': { get: {}, delete: {} },
        '/user/{id}/Orders': { get: {} },
        '/products.json': { get: {} }
      }
    }, null, 2)
  }
};
