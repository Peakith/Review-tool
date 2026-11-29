'use strict';
/**
 * E-mail versturen via de eigen mailserver van de studio (SMTP, ingesteld in instellingen.env).
 * Zonder SMTP-instellingen bestaat er geen mailer en wordt er niets gemaild.
 */
function createMailer(smtp) {
  if (!smtp) return null;
  let nodemailer;
  // Optioneel onderdeel: ontbreekt het (installatie zonder internet), dan start de app gewoon, zonder mail.
  try { nodemailer = require('nodemailer'); } catch {
    console.error('E-mail staat aan (SMTP_HOST), maar het onderdeel "nodemailer" ontbreekt. Start de app één keer met internet.');
    return null;
  }
  const transport = nodemailer.createTransport({
    host: smtp.host, port: smtp.port, secure: smtp.secure,
    auth: smtp.user ? { user: smtp.user, pass: smtp.pass } : undefined,
  });
  return { send: (msg) => transport.sendMail({ from: smtp.from, ...msg }) };
}

module.exports = { createMailer };
