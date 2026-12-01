// Email: order receipts, shipping/pickup notices, staff alerts, sign-in codes.
// Set GMAIL_USER + GMAIL_APP_PASSWORD (Google Workspace, same as Ballistic HQ) or SMTP_URL.
import nodemailer from 'nodemailer';

export function mailer({ smtpUrl, gmailUser, gmailPass, from, staff }) {
  const t = smtpUrl === 'log' ? nodemailer.createTransport({ jsonTransport: true }) : smtpUrl ? nodemailer.createTransport(smtpUrl)
    : gmailUser && gmailPass ? nodemailer.createTransport({ host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: gmailUser.trim(), pass: gmailPass.replace(/\s+/g, '') } }) : null;
  async function send(to, subject, text, html) {
    if (!t || !to) { console.log(`[email off] ${subject} -> ${to || 'nobody'}`); return false; }
    try { await t.sendMail({ from, to, subject, text, html }); if (smtpUrl === 'log') console.log(`[email test] to ${to}: ${subject} | ${String(text).slice(0, 160)}`); return true; }
    catch (e) { console.error('Email failed:', e.message); last.error = e.message; last.at = Date.now(); return false; }
  }
  const last = { error: '', at: 0 };
  // In plain words for screens: why the last email failed (Google rejecting the app password is the usual one)
  const why = () => /535|Username and Password not accepted|Invalid login/i.test(last.error)
    ? 'Google rejected the store’s email password. In Render → ballistic-store → Environment, paste the current Google app password into GMAIL_APP_PASSWORD and redeploy.'
    : last.error ? 'The email server said: ' + last.error.slice(0, 160) : '';
  return { enabled: !!t, send, why, staff: (subject, text, html) => send(staff, subject, text, html) };
}

const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const $ = n => '$' + (+n || 0).toFixed(2);

// Simple, good-looking HTML email that works in Gmail/Outlook (tables + inline styles).
export function emailHtml({ title, intro, order, button, footer, storeName = 'Ballistic Fabrication', phone = '(520) 888-4441', logo }) {
  const items = order ? JSON.parse(order.items || '[]') : [];
  const rows = items.map(i => `<tr><td style="padding:8px 0;border-bottom:1px solid #eee;font-size:14px">${esc(i.name)}${i.options?.length ? `<div style="color:#777;font-size:12px">${i.options.map(o => esc(o.name + ': ' + o.value)).join(' · ')}</div>` : ''}<div style="color:#999;font-size:12px">SKU ${esc(i.sku)}</div></td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:center;font-size:14px">${i.qty}</td><td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;font-size:14px">${$(i.line)}</td></tr>`).join('');
  const ship = order ? JSON.parse(order.ship || '{}') : {};
  return `<!doctype html><html><body style="margin:0;background:#f2f2f2;font-family:Arial,Helvetica,sans-serif;color:#1b1c1e">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f2f2f2;padding:24px 0"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#fff;border-radius:8px;overflow:hidden">
<tr><td style="background:#111;padding:18px 24px;border-bottom:4px solid #E4202A">${logo ? `<img src="${esc(logo)}" alt="${esc(storeName)}" height="34" style="display:block;height:34px">` : `<span style="color:#fff;font-size:20px;font-weight:bold;letter-spacing:1px">${esc(storeName.toUpperCase())}</span>`}</td></tr>
<tr><td style="padding:24px">
<h1 style="margin:0 0 10px;font-size:22px">${esc(title)}</h1>
<p style="margin:0 0 18px;font-size:15px;line-height:1.5;color:#333">${intro}</p>
${button ? `<p style="margin:0 0 20px"><a href="${esc(button.url)}" style="background:#E4202A;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-weight:bold;display:inline-block">${esc(button.label)}</a></p>` : ''}
${order ? `<table width="100%" cellpadding="0" cellspacing="0"><tr><th align="left" style="font-size:12px;color:#777;border-bottom:2px solid #111;padding-bottom:6px">ITEM</th><th style="font-size:12px;color:#777;border-bottom:2px solid #111;padding-bottom:6px">QTY</th><th align="right" style="font-size:12px;color:#777;border-bottom:2px solid #111;padding-bottom:6px">TOTAL</th></tr>${rows}
<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:#555">Subtotal</td><td align="right" style="font-size:14px">${$(order.subtotal)}</td></tr>
<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:#555">${esc(order.shipping_method || 'Shipping')}</td><td align="right" style="font-size:14px">${$(order.shipping)}</td></tr>
${order.tax ? `<tr><td colspan="2" style="padding:6px 0;font-size:14px;color:#555">Tax</td><td align="right" style="font-size:14px">${$(order.tax)}</td></tr>` : ''}
<tr><td colspan="2" style="padding:8px 0;font-size:16px;font-weight:bold;border-top:2px solid #111">Total</td><td align="right" style="font-size:16px;font-weight:bold;border-top:2px solid #111">${$(order.total)}</td></tr></table>
${!order.pickup && ship.line1 ? `<p style="font-size:13px;color:#555;margin:18px 0 0"><b>Shipping to</b><br>${esc(ship.name)}<br>${esc(ship.line1)}${ship.line2 ? '<br>' + esc(ship.line2) : ''}<br>${esc(ship.city)}, ${esc(ship.state)} ${esc(ship.postal_code)}</p>` : ''}` : ''}
${footer ? `<p style="font-size:13px;color:#555;margin:18px 0 0">${footer}</p>` : ''}
</td></tr>
<tr><td style="background:#fafafa;padding:16px 24px;font-size:12px;color:#888;border-top:1px solid #eee">${esc(storeName)} · 2010 W. McMillan St, Tucson, AZ 85705 · ${esc(phone)}</td></tr>
</table></td></tr></table></body></html>`;
}
