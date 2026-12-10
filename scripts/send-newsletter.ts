import { readFileSync, existsSync, readdirSync } from 'fs';
import { join, resolve } from 'path';
import { render } from '@react-email/render';
import { Resend } from 'resend';
import WeeklyNewsletter from '../src/emails/WeeklyNewsletter.js';

// Load .env from project root
const envPath = join(resolve('.'), '.env');
if (existsSync(envPath)) {
  const envContent = readFileSync(envPath, 'utf-8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const [key, ...rest] = trimmed.split('=');
    process.env[key.trim()] = rest.join('=').trim();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const editionArg = args.find((a) => a.startsWith('--edition='));
  const testEmail = args.find((a) => a.startsWith('--to='))?.split('=')[1];

  // Find the edition to send
  const editionsDir = join(resolve('.'), 'src', 'content', 'editions');
  let editionSlug: string;

  if (editionArg) {
    editionSlug = editionArg.split('=')[1];
  } else {
    // Use the latest edition
    const files = readdirSync(editionsDir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .reverse();
    if (files.length === 0) {
      console.error('Nenhuma edição encontrada.');
      process.exit(1);
    }
    editionSlug = files[0].replace('.json', '');
  }

  const editionPath = join(editionsDir, `${editionSlug}.json`);
  if (!existsSync(editionPath)) {
    console.error(`Edição não encontrada: ${editionPath}`);
    process.exit(1);
  }

  const edition = JSON.parse(readFileSync(editionPath, 'utf-8'));

  console.log(`\n📧 LX Cult(ure) — Enviar Newsletter`);
  console.log(`   Edição: ${editionSlug}`);
  console.log(`   Eventos: ${edition.events?.length || 0}`);
  console.log(`   Modo: ${dryRun ? 'DRY RUN' : 'PRODUÇÃO'}`);
  console.log('');

  // Render email HTML
  console.log('A renderizar email...');
  const html = await render(
    WeeklyNewsletter({ edition, siteUrl: 'https://lxculture.pt' })
  );
  const text = await render(
    WeeklyNewsletter({ edition, siteUrl: 'https://lxculture.pt' }),
    { plainText: true }
  );

  console.log(`  HTML: ${html.length} caracteres`);
  console.log(`  Texto: ${text.length} caracteres`);
  console.log(`  Assunto: ${buildSubject(edition)}`);

  if (dryRun) {
    // Save HTML to file for preview
    const previewPath = join(resolve('.'), 'dist', 'newsletter-preview.html');
    const { mkdirSync, writeFileSync } = await import('fs');
    mkdirSync(join(resolve('.'), 'dist'), { recursive: true });
    writeFileSync(previewPath, html);
    console.log(`\n✓ Preview guardado em: ${previewPath}`);
    console.log('  Abre no browser para ver o resultado.');

    if (testEmail) {
      // Send to test email
      const apiKey = process.env.RESEND_API_KEY;
      if (!apiKey) {
        console.error('\nRESEND_API_KEY não configurada. Adicione ao .env');
        process.exit(1);
      }

      const resend = new Resend(apiKey);
      console.log(`\nA enviar para ${testEmail}...`);

      const result = await resend.emails.send({
        from: 'LX Cult(ure) <newsletter@lxculture.pt>',
        to: testEmail,
        subject: `[TEST] ${buildSubject(edition)}`,
        html,
        text,
      });

      console.log(`✓ Email de teste enviado: ${JSON.stringify(result)}`);
    }

    return;
  }

  // Production send
  const apiKey = process.env.RESEND_API_KEY;
  const segmentId = process.env.RESEND_SEGMENT_ID;

  if (!apiKey) {
    console.error('RESEND_API_KEY não configurada.');
    process.exit(1);
  }

  if (!segmentId) {
    console.error('RESEND_SEGMENT_ID não configurado.');
    process.exit(1);
  }

  const resend = new Resend(apiKey);
  const subject = buildSubject(edition);

  console.log(`\nA enviar para segmento ${segmentId}...`);
  console.log(`Assunto: ${subject}`);

  const result = await resend.broadcasts.create({
    segmentId,
    from: 'LX Cult(ure) <newsletter@lxculture.pt>',
    subject,
    html,
    text,
    send: true,
  });

  console.log(`\n✓ Newsletter enviada!`);
  console.log(`  Resultado: ${JSON.stringify(result)}`);
}

interface SubjectEvent {
  title: string;
  featured: boolean;
  aiScore: number;
  status?: string;
}

/**
 * Lead with what is on, not with a week number: the subject line is the
 * only thing most subscribers read before deciding to open.
 */
export function buildSubject(edition: {
  weekNumber: number;
  dateRange: { start: string; end: string };
  events: SubjectEvent[];
}): string {
  const range = formatDateRange(edition.dateRange.start, edition.dateRange.end);
  const ranked = [...edition.events].sort(
    (a, b) =>
      Number(b.featured) - Number(a.featured) ||
      Number(b.status !== 'ongoing') - Number(a.status !== 'ongoing') ||
      b.aiScore - a.aiScore
  );
  const lead = ranked[0]?.title.replace(/["«»]/g, '').trim();
  if (!lead) return `LX Cult(ure) · ${range}`;

  const others = edition.events.length - 1;
  const hook = others > 0 ? `${lead} e mais ${others}` : lead;
  const subject = `${hook} · ${range}`;
  return subject.length <= 90 ? subject : `${lead.slice(0, 60).trim()}… · ${range}`;
}

function formatDateRange(start: string, end: string): string {
  const months = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];
  const s = new Date(start);
  const e = new Date(end);
  return s.getMonth() === e.getMonth()
    ? `${s.getDate()}–${e.getDate()} ${months[s.getMonth()]}`
    : `${s.getDate()} ${months[s.getMonth()]} – ${e.getDate()} ${months[e.getMonth()]}`;
}

main().catch((error) => {
  console.error('Erro:', error);
  process.exit(1);
});
