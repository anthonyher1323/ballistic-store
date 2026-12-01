// Stand-in for the PayPal REST API (port 9994) for local tests.
import http from 'node:http';
const orders = new Map(); let n = 0; const log = [];
const send = (res, code, j) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(j)); };
http.createServer((req, res) => {
  let b = ''; req.on('data', c => (b += c)); req.on('end', () => {
    const body = b && req.headers['content-type']?.includes('json') ? JSON.parse(b) : b;
    log.push([req.method, req.url]);
    if (req.url === '/v1/oauth2/token') return send(res, 200, { access_token: 'tok', expires_in: 32000 });
    if (req.url === '/_log') return send(res, 200, log);
    let m;
    if (req.method === 'POST' && req.url === '/v2/checkout/orders') {
      const id = 'PP' + (++n); const o = { id, status: 'CREATED', ...body, payer: { name: { given_name: 'Pat', surname: 'Buyer' }, email_address: 'pat@example.com' } };
      orders.set(id, o); return send(res, 201, o);
    }
    if ((m = req.url.match(/^\/v2\/checkout\/orders\/([^/]+)$/))) {
      const o = orders.get(m[1]); if (!o) return send(res, 404, { message: 'nope' });
      if (req.method === 'GET') return send(res, 200, o);
      if (req.method === 'PATCH') { for (const op of body) { const pu = o.purchase_units[0]; if (/amount$/.test(op.path)) pu.amount = op.value; if (/options$/.test(op.path)) pu.shipping.options = op.value; } return send(res, 200, o); }
    }
    if (req.url === '/_approve') { const o = orders.get(body.id); o.status = 'APPROVED'; const pu = o.purchase_units[0]; if (body.address) { pu.shipping = { ...(pu.shipping || {}), name: { full_name: 'Pat Buyer' }, address: body.address }; } if (body.option && pu.shipping?.options) pu.shipping.options.forEach(x => (x.selected = x.id === body.option)); return send(res, 200, o); }
    if ((m = req.url.match(/^\/v2\/checkout\/orders\/([^/]+)\/capture$/))) {
      const o = orders.get(m[1]); o.status = 'COMPLETED'; o.purchase_units[0].payments = { captures: [{ id: 'CAP-' + o.id, status: 'COMPLETED', amount: o.purchase_units[0].amount }] }; return send(res, 201, o);
    }
    if ((m = req.url.match(/^\/v2\/payments\/captures\/([^/]+)\/refund$/))) return send(res, 201, { id: 'R1', status: 'COMPLETED', amount: body.amount });
    send(res, 404, { message: 'unknown ' + req.url });
  });
}).listen(9994, () => console.log('mock paypal on 9994'));
