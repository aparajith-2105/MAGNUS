import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import { exec } from 'child_process';
import PDFDocument from 'pdfkit';
import PptxGenJS from 'pptxgenjs';
import { Document, Packer, Paragraph, HeadingLevel, TextRun } from 'docx';
import ExcelJS from 'exceljs';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3001;
const DEFAULT_CITY = process.env.DEFAULT_CITY || 'Madurai';

app.use(cors());
app.use(express.json({ limit: '25mb' }));

// Initialize Gemini SDK
const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Initialize Firebase Admin SDK (with graceful local JSON fallback)
let db = null;
let cloudConnected = false;
const serviceKeyPath = path.join(__dirname, 'serviceAccountKey.json');

try {
  if (fs.existsSync(serviceKeyPath)) {
    const serviceAccount = JSON.parse(fs.readFileSync(serviceKeyPath, 'utf-8'));
    if (!getApps().length) {
      initializeApp({
        credential: cert(serviceAccount),
      });
    }
    db = getFirestore();
    cloudConnected = true;
    console.log('✅ Firebase Firestore connected.');
  } else {
    console.log('⚠️ serviceAccountKey.json not found — using local memory fallback.');
  }
} catch (err) {
  console.error('⚠️ Firebase initialization failed, using local fallback:', err.message);
}

// Local Memory Fallback Store
const LOCAL_MEMORY_FILE = path.join(__dirname, 'magnus-memory.json');

const DEFAULT_MEMORY = {
  preferredName: 'Sir',
  facts: [],
  contacts: {},
  messages: [
    {
      id: 'init-1',
      sender: 'MAGNUS',
      text: 'At your command. All systems nominal.',
      timestamp: 'System Online',
    },
  ],
};

function normalizePasscode(raw = '') {
  return String(raw)
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const EXPECTED_PASSCODE = normalizePasscode(
  process.env.MAGNUS_PASSCODE || 'what is your name magnus'
);

function isAuthorized(req) {
  const headerCode = req.headers['x-magnus-passcode'] || req.body?.passcode || '';
  return normalizePasscode(headerCode) === EXPECTED_PASSCODE;
}

function buildDisplayPayload({ kind, title, subtitle = '', body = '', url = null, label = null }) {
  return {
    kind,
    title,
    subtitle,
    body,
    url,
    label,
  };
}

async function loadMemory() {
  if (cloudConnected && db) {
    try {
      const doc = await db.collection('magnus_state').doc('primary_user').get();
      if (doc.exists) {
        return { ...DEFAULT_MEMORY, ...doc.data() };
      }
      await db.collection('magnus_state').doc('primary_user').set(DEFAULT_MEMORY);
      return { ...DEFAULT_MEMORY };
    } catch (err) {
      console.error('Firestore read error:', err.message);
    }
  }

  try {
    if (fs.existsSync(LOCAL_MEMORY_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(LOCAL_MEMORY_FILE, 'utf-8'));
      return { ...DEFAULT_MEMORY, ...parsed };
    }
  } catch {}
  return { ...DEFAULT_MEMORY };
}

async function saveMemory(memoryData) {
  const trimmedMessages = (memoryData.messages || []).slice(-40);
  const payload = {
    preferredName: memoryData.preferredName || 'Sir',
    facts: memoryData.facts || [],
    contacts: memoryData.contacts || {},
    messages: trimmedMessages,
  };

  if (cloudConnected && db) {
    try {
      await db.collection('magnus_state').doc('primary_user').set(payload, { merge: true });
    } catch (err) {
      console.error('Firestore write error:', err.message);
    }
  }

  try {
    fs.writeFileSync(LOCAL_MEMORY_FILE, JSON.stringify(payload, null, 2), 'utf-8');
  } catch {}

  return payload;
}

// Helper: Run Windows PowerShell / Shell Command Safely
function runWinCommand(cmd) {
  return new Promise((resolve) => {
    exec(cmd, { windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        resolve({ ok: false, error: stderr || error.message });
      } else {
        resolve({ ok: true, output: stdout.trim() });
      }
    });
  });
}

// Helper: Search Common User Folders for a Matching File (up to 3 levels deep)
function findUserFile(queryName) {
  const userHome = os.homedir();
  const searchRoots = [
    path.join(userHome, 'Downloads'),
    path.join(userHome, 'Documents'),
    path.join(userHome, 'Desktop'),
  ];
  const cleanQuery = queryName.toLowerCase().trim();

  function walk(dir, depth) {
    if (depth > 3 || !fs.existsSync(dir)) return null;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return null;
    }

    for (const entry of entries) {
      if (entry.isFile()) {
        const lowerName = entry.name.toLowerCase();
        const baseName = path.parse(lowerName).name;
        if (lowerName === cleanQuery || baseName === cleanQuery) {
          return path.join(dir, entry.name);
        }
      }
    }

    for (const entry of entries) {
      if (entry.isFile() && entry.name.toLowerCase().includes(cleanQuery)) {
        return path.join(dir, entry.name);
      }
    }

    for (const entry of entries) {
      if (
        entry.isDirectory() &&
        entry.name !== 'node_modules' &&
        !entry.name.startsWith('.')
      ) {
        const found = walk(path.join(dir, entry.name), depth + 1);
        if (found) return found;
      }
    }

    return null;
  }

  for (const root of searchRoots) {
    const match = walk(root, 0);
    if (match) return match;
  }
  return null;
}

// Helper: Send Media / Volume Keystrokes via PowerShell WScript.Shell
function sendMediaKey(vkHex) {
  const ps = `powershell -NoProfile -Command "$ws = New-Object -ComObject WScript.Shell; $ws.SendKeys([char]${vkHex})"`;
  return runWinCommand(ps);
}

// 5-Minute In-Memory Response Cache + 429-Resilient Model Fallback
const responseCache = new Map();

async function generateTextWithFallback(
  contents,
  systemInstruction,
  maxOutputTokens = 220,
  useSearchGrounding = false
) {
  const cacheKey = JSON.stringify({ contents, maxOutputTokens, useSearchGrounding });
  const cached = responseCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 5 * 60 * 1000) {
    console.log('⚡ Served from 5-min cache (0 API quota used)');
    return cached.text;
  }

  const candidateModels = [
    process.env.GEMINI_MODEL,
    'gemini-3.5-flash-lite',
    'gemini-3.8-flash',
    'gemini-3.7-flash',
    'gemini-3.6-flash',
  ].filter(Boolean);

  const attemptModes = useSearchGrounding ? [true, false] : [false];
  let lastError = null;

  for (const searchFlag of attemptModes) {
    for (const modelName of candidateModels) {
      try {
        const config = {
          systemInstruction,
          temperature: 0.5,
          maxOutputTokens,
        };
        if (searchFlag) {
          config.tools = [{ googleSearch: {} }];
        }

        const response = await ai.models.generateContent({
          model: modelName,
          contents,
          config,
        });
        const text = (response.text || '').trim();
        if (text) {
          console.log(`✅ Answered by ${modelName}${searchFlag ? ' [Search]' : ' [Standard]'}`);
          responseCache.set(cacheKey, { text, ts: Date.now() });
          return text;
        }
      } catch (modelErr) {
        lastError = modelErr;
        console.warn(
          `⚠️ ${modelName} (search=${searchFlag}) failed: ${modelErr.status || modelErr.message}`
        );
      }
    }
  }

  throw lastError || new Error('All configured Gemini models returned empty output.');
}

// Helper: Generate Image via Verified Gemini / Nano Banana Models + Guaranteed SVG Fallback
async function generateMagnusImage(prompt) {
  const imageModels = [
    'gemini-3.1-flash-lite-image',
    'gemini-3.1-flash-image',
    'gemini-nano-banana-3',
    'gemini-nano-banana-2.1',
  ];

  for (const modelName of imageModels) {
    try {
      const res = await ai.models.generateContent({
        model: modelName,
        contents: `Generate a high-quality image: ${prompt}`,
        config: {
          responseModalities: ['IMAGE', 'TEXT'],
        },
      });
      const parts = res?.candidates?.[0]?.content?.parts || [];
      const imgPart = parts.find((p) => p.inlineData?.data);
      if (imgPart) {
        console.log(`✅ Image generated by ${modelName}`);
        const mime = imgPart.inlineData.mimeType || 'image/png';
        return `data:${mime};base64,${imgPart.inlineData.data}`;
      }
    } catch (imgErr) {
      console.warn(`⚠️ Image model ${modelName} failed: ${imgErr.status || imgErr.message}`);
    }
  }

  const escaped = String(prompt)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

  const words = escaped.split(/\s+/);
  const lines = [];
  let current = '';
  for (const w of words) {
    if ((current + ' ' + w).trim().length > 34) {
      lines.push(current.trim());
      current = w;
    } else {
      current = (current + ' ' + w).trim();
    }
  }
  if (current) lines.push(current);

  const svgTextLines = lines
    .slice(0, 4)
    .map(
      (line, idx) =>
        `<text x="400" y="${255 + idx * 32}" text-anchor="middle" fill="#FFF3D1" font-family="Segoe UI, Arial, sans-serif" font-size="22" font-weight="600">${line}</text>`
    )
    .join('');

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500">
    <defs>
      <radialGradient id="bgGlow" cx="50%" cy="45%" r="60%">
        <stop offset="0%" stop-color="#261B08"/>
        <stop offset="100%" stop-color="#08090C"/>
      </radialGradient>
      <radialGradient id="coreGlow" cx="50%" cy="50%" r="50%">
        <stop offset="0%" stop-color="#FFF3D1"/>
        <stop offset="45%" stop-color="#F5A623"/>
        <stop offset="100%" stop-color="#C87D10" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="800" height="500" rx="24" fill="url(#bgGlow)"/>
    <rect x="18" y="18" width="764" height="464" rx="18" fill="none" stroke="#F5A623" stroke-opacity="0.35" stroke-width="1.5"/>
    <circle cx="400" cy="145" r="85" fill="url(#coreGlow)" opacity="0.55"/>
    <ellipse cx="400" cy="145" rx="125" ry="34" fill="none" stroke="#F5A623" stroke-opacity="0.55" stroke-width="1.2" transform="rotate(-14 400 145)"/>
    <ellipse cx="400" cy="145" rx="125" ry="34" fill="none" stroke="#FFD173" stroke-opacity="0.35" stroke-width="1" transform="rotate(18 400 145)"/>
    <circle cx="400" cy="145" r="14" fill="#FFF3D1"/>
    <text x="400" y="212" text-anchor="middle" fill="#F5A623" font-family="Segoe UI, Arial, sans-serif" font-size="12" letter-spacing="5">M.A.G.N.U.S. VISUAL SYNTHESIS</text>
    ${svgTextLines}
    <text x="400" y="435" text-anchor="middle" fill="#8E929F" font-family="Segoe UI, Arial, sans-serif" font-size="12">Image model quota unavailable — local vector card rendered instead</text>
  </svg>`;

  return `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`;
}

// Helper: Build Formatted PDF Buffer using PDFKit
function createPdfBase64(title, bodyText) {
  return new Promise((resolve, reject) => {
    try {
      const doc = new PDFDocument({ margin: 50, size: 'A4' });
      const chunks = [];

      doc.on('data', (chunk) => chunks.push(chunk));
      doc.on('end', () => {
        const buffer = Buffer.concat(chunks);
        resolve(`data:application/pdf;base64,${buffer.toString('base64')}`);
      });
      doc.on('error', reject);

      doc
        .fillColor('#B47209')
        .fontSize(10)
        .font('Helvetica-Bold')
        .text('M.A.G.N.U.S. NEURAL DOCUMENT SYNTHESIS', { align: 'left' });

      doc.moveDown(0.3);
      doc.fillColor('#111319').fontSize(20).font('Helvetica-Bold').text(title);

      doc
        .moveDown(0.2)
        .fillColor('#666666')
        .fontSize(9)
        .font('Helvetica')
        .text(
          `Generated on ${new Date().toLocaleDateString('en-IN', {
            day: 'numeric',
            month: 'long',
            year: 'numeric',
          })}`
        );

      doc
        .moveDown(0.8)
        .moveTo(50, doc.y)
        .lineTo(545, doc.y)
        .strokeColor('#F5A623')
        .lineWidth(1.2)
        .stroke();

      doc.moveDown(1);

      const lines = bodyText.split('\n');
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) {
          doc.moveDown(0.45);
          continue;
        }
        if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
          const heading = line.replace(/^#+\s*/, '').replace(/\*\*/g, '');
          doc.moveDown(0.4);
          doc.fillColor('#111319').fontSize(13).font('Helvetica-Bold').text(heading);
          doc.moveDown(0.2);
        } else if (line.startsWith('- ') || line.startsWith('* ')) {
          const bullet = line.replace(/^[-*]\s*/, '').replace(/\*\*/g, '');
          doc
            .fillColor('#222222')
            .fontSize(11)
            .font('Helvetica')
            .text(`•  ${bullet}`, { indent: 12, lineGap: 3 });
        } else {
          const clean = line.replace(/\*\*/g, '');
          doc
            .fillColor('#222222')
            .fontSize(11)
            .font('Helvetica')
            .text(clean, { lineGap: 3 });
        }
      }

      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

// Helper: Build PowerPoint (.pptx) Presentation via PptxGenJS
async function createPptxBase64(topic, rawJsonOrMarkdown) {
  const pptx = new PptxGenJS();
  pptx.layout = 'LAYOUT_16x9';
  pptx.title = topic;

  let slidesData = [];
  try {
    const cleaned = rawJsonOrMarkdown.replace(/```json|```/gi, '').trim();
    const parsed = JSON.parse(cleaned);
    if (Array.isArray(parsed)) slidesData = parsed;
  } catch {
    const sections = rawJsonOrMarkdown.split(/^##\s+/m).filter(Boolean);
    slidesData = sections.map((sec) => {
      const lines = sec.split('\n').map((l) => l.trim()).filter(Boolean);
      const title = lines[0]?.replace(/\*\*/g, '') || topic;
      const bullets = lines
        .slice(1)
        .map((l) => l.replace(/^[-*•]\s*/, '').replace(/\*\*/g, ''))
        .slice(0, 5);
      return { title, bullets };
    });
  }

  if (slidesData.length === 0) {
    slidesData = [{ title: topic, bullets: ['Generated by M.A.G.N.U.S. Neural Core'] }];
  }

  const titleSlide = pptx.addSlide();
  titleSlide.background = { color: '08090C' };
  titleSlide.addText('M.A.G.N.U.S. PRESENTATION ENGINE', {
    x: 0.8,
    y: 1.5,
    w: 8.4,
    fontSize: 12,
    bold: true,
    color: 'F5A623',
    charSpacing: 4,
  });
  titleSlide.addText(topic.toUpperCase(), {
    x: 0.8,
    y: 2.1,
    w: 8.4,
    h: 1.6,
    fontSize: 32,
    bold: true,
    color: 'FFF3D1',
  });
  titleSlide.addText(
    `Synthesized on ${new Date().toLocaleDateString('en-IN', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    })}`,
    {
      x: 0.8,
      y: 4.1,
      w: 8.4,
      fontSize: 13,
      color: '8E929F',
    }
  );

  for (const s of slidesData.slice(0, 10)) {
    const slide = pptx.addSlide();
    slide.background = { color: '0E1117' };

    slide.addShape(pptx.ShapeType.rect, {
      x: 0.6,
      y: 0.55,
      w: 0.12,
      h: 0.55,
      fill: { color: 'F5A623' },
    });

    slide.addText(String(s.title || topic).replace(/\*\*/g, ''), {
      x: 0.85,
      y: 0.5,
      w: 8.5,
      h: 0.65,
      fontSize: 22,
      bold: true,
      color: 'FFF3D1',
    });

    const bulletItems = (Array.isArray(s.bullets) ? s.bullets : [])
      .slice(0, 6)
      .map((b) => ({
        text: String(b).replace(/\*\*/g, ''),
        options: { bullet: { code: '2022' }, color: 'E4E0D8', fontSize: 16, breakLine: true },
      }));

    if (bulletItems.length > 0) {
      slide.addText(bulletItems, {
        x: 0.85,
        y: 1.4,
        w: 8.4,
        h: 3.7,
        valign: 'top',
        paraSpaceAfter: 12,
      });
    }
  }

  const base64 = await pptx.write({ outputType: 'base64' });
  return `data:application/vnd.openxmlformats-officedocument.presentationml.presentation;base64,${base64}`;
}

// Helper: Build Word (.docx) Document via docx
async function createDocxBase64(title, bodyText) {
  const children = [
    new Paragraph({
      children: [
        new TextRun({
          text: 'M.A.G.N.U.S. NEURAL DOCUMENT SYNTHESIS',
          bold: true,
          size: 18,
          color: 'B47209',
        }),
      ],
      spacing: { after: 120 },
    }),
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 240 },
    }),
  ];

  const lines = bodyText.split('\n');
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;

    if (line.startsWith('### ') || line.startsWith('## ') || line.startsWith('# ')) {
      children.push(
        new Paragraph({
          text: line.replace(/^#+\s*/, '').replace(/\*\*/g, ''),
          heading: HeadingLevel.HEADING_2,
          spacing: { before: 240, after: 120 },
        })
      );
    } else if (line.startsWith('- ') || line.startsWith('* ')) {
      children.push(
        new Paragraph({
          text: line.replace(/^[-*]\s*/, '').replace(/\*\*/g, ''),
          bullet: { level: 0 },
          spacing: { after: 80 },
        })
      );
    } else {
      children.push(
        new Paragraph({
          text: line.replace(/\*\*/g, ''),
          spacing: { after: 120 },
        })
      );
    }
  }

  const doc = new Document({
    sections: [{ properties: {}, children }],
  });

  const buffer = await Packer.toBuffer(doc);
  return `data:application/vnd.openxmlformats-officedocument.wordprocessingml.document;base64,${buffer.toString(
    'base64'
  )}`;
}

// Helper: Parse Tabular JSON Rows from Gemini Output
function parseTableRows(rawText) {
  const cleaned = rawText.replace(/```json|```/gi, '').trim();
  const parsed = JSON.parse(cleaned);
  if (Array.isArray(parsed) && parsed.length > 0) {
    return parsed;
  }
  throw new Error('Structured table output was empty.');
}

// Helper: Build Excel (.xlsx) Workbook via ExcelJS
async function createXlsxBase64(sheetTitle, rows) {
  const workbook = new ExcelJS.Workbook();
  const safeSheetName = sheetTitle.replace(/[\\/*?:[\]]/g, '').slice(0, 28) || 'MAGNUS Data';
  const sheet = workbook.addWorksheet(safeSheetName);

  const headers = Object.keys(rows[0]);
  sheet.columns = headers.map((h) => ({
    header: h,
    key: h,
    width: Math.max(16, h.length + 6),
  }));

  const headerRow = sheet.getRow(1);
  headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
  headerRow.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF1F2937' },
  };
  headerRow.alignment = { vertical: 'middle', horizontal: 'left' };
  headerRow.height = 24;

  rows.forEach((rowObj) => {
    sheet.addRow(rowObj);
  });

  sheet.columns.forEach((col) => {
    let maxLen = String(col.header || '').length;
    col.eachCell?.({ includeEmpty: false }, (cell) => {
      const len = String(cell.value || '').length;
      if (len > maxLen) maxLen = len;
    });
    col.width = Math.min(45, Math.max(14, maxLen + 4));
  });

  const buffer = await workbook.xlsx.writeBuffer();
  return `data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,${Buffer.from(
    buffer
  ).toString('base64')}`;
}

// Helper: Build UTF-8 CSV Data URL
function createCsvBase64(rows) {
  const headers = Object.keys(rows[0]);
  const escapeCell = (val) => {
    const str = String(val ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const csvLines = [
    headers.map(escapeCell).join(','),
    ...rows.map((r) => headers.map((h) => escapeCell(r[h])).join(',')),
  ];

  const csvString = csvLines.join('\n');
  return `data:text/csv;charset=utf-8;base64,${Buffer.from(csvString, 'utf-8').toString('base64')}`;
}

// Helper: Decode WMO Weather Codes into Readable Descriptions
function describeWeatherCode(code) {
  if (code === 0) return 'clear skies';
  if ([1, 2, 3].includes(code)) return 'partly cloudy skies';
  if ([45, 48].includes(code)) return 'foggy conditions';
  if ([51, 53, 55, 61, 63, 65, 80, 81, 82].includes(code)) return 'rain';
  if ([71, 73, 75, 77, 85, 86].includes(code)) return 'snow';
  if ([95, 96, 99].includes(code)) return 'thunderstorms';
  return 'moderate conditions';
}

// Live Global City Weather Fetcher
async function getCityWeatherReport(cityName, preferredName = 'Sir') {
  try {
    const geoRes = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        cityName
      )}&count=1&language=en&format=json`
    );
    const geoData = await geoRes.json();
    const place = geoData?.results?.[0];

    if (!place) {
      return `I could not locate coordinates for "${cityName}", ${preferredName}.`;
    }

    const weatherRes = await fetch(
      `https://api.open-meteo.com/v1/forecast?latitude=${place.latitude}&longitude=${place.longitude}&current=temperature_2m,relative_humidity_2m,wind_speed_10m,weather_code`
    );
    const weatherData = await weatherRes.json();
    const current = weatherData?.current;

    if (!current) {
      return `Weather telemetry for ${place.name} is temporarily unavailable, ${preferredName}.`;
    }

    const locationLabel = [place.name, place.admin1, place.country].filter(Boolean).join(', ');
    const condition = describeWeatherCode(current.weather_code);

    return `In ${locationLabel}, it is currently ${current.temperature_2m}°C with ${condition}, ${current.relative_humidity_2m}% humidity, and winds at ${current.wind_speed_10m} km/h, ${preferredName}.`;
  } catch {
    return `Unable to reach weather satellites for ${cityName} right now, ${preferredName}.`;
  }
}

// Live Daily Briefing Data Fetcher
async function buildDailyBriefing(preferredName = 'Sir', facts = []) {
  const now = new Date();
  const dateStr = now.toLocaleDateString('en-IN', {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  const timeStr = now.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
  });

  let weatherSummary = 'Weather telemetry is currently offline.';
  try {
    const [maduraiRes, thanjavurRes] = await Promise.all([
      fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=9.9252&longitude=78.1198&current_weather=true'
      ),
      fetch(
        'https://api.open-meteo.com/v1/forecast?latitude=10.7870&longitude=79.1378&current_weather=true'
      ),
    ]);
    const maduraiData = await maduraiRes.json();
    const thanjavurData = await thanjavurRes.json();

    const mTemp = maduraiData?.current_weather?.temperature;
    const tTemp = thanjavurData?.current_weather?.temperature;
    if (mTemp !== undefined && tTemp !== undefined) {
      weatherSummary = `Madurai is currently ${mTemp}°C and Thanjavur is ${tTemp}°C.`;
    }
  } catch {}

  let headlines = [];
  try {
    const rssRes = await fetch('https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en');
    const xml = await rssRes.text();
    const matches = [
      ...xml.matchAll(
        /<item>[\s\S]*?<title><!\[CDATA\[(.*?)\]\]><\/title>|<item>[\s\S]*?<title>(.*?)<\/title>/g
      ),
    ];
    headlines = matches
      .slice(0, 3)
      .map((m) => (m[1] || m[2] || '').replace(/\s+-\s+[^-]+$/, '').trim())
      .filter(Boolean);
  } catch {}

  const newsPart =
    headlines.length > 0
      ? `Top headlines: ${headlines.join('. ')}.`
      : 'Headline feed is momentarily unreachable.';

  const memoryPart =
    facts.length > 0
      ? `You have ${facts.length} active memory note${facts.length > 1 ? 's' : ''}, including: ${facts
          .slice(-2)
          .join('; ')}.`
      : 'No pending personal reminders stored in memory.';

  return `Good day, ${preferredName}. It is ${timeStr} on ${dateStr}. ${weatherSummary} ${newsPart} ${memoryPart} All MAGNUS systems are nominal.`;
}

// Zero-Quota Live News Fetcher via Google News RSS
async function fetchLiveNewsRss(query = '') {
  const trimmed = query.trim();
  const rssUrl = trimmed
    ? `https://news.google.com/rss/search?q=${encodeURIComponent(trimmed)}&hl=en-IN&gl=IN&ceid=IN:en`
    : 'https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en';

  const rssRes = await fetch(rssUrl);
  const xml = await rssRes.text();

  const matches = [
    ...xml.matchAll(
      /<item>[\s\S]*?<title><!\[CDATA\[(.*?)\]\]><\/title>|<item>[\s\S]*?<title>(.*?)<\/title>/g
    ),
  ];

  const headlines = matches
    .slice(0, 5)
    .map((m) => (m[1] || m[2] || '').replace(/\s+-\s+[^-]+$/, '').trim())
    .filter(Boolean);

  return headlines;
}

// Zero-Quota Live Web Context Fetcher (feeds fresh snippets to Gemini without googleSearch 429)
async function fetchLiveContextForQuery(query) {
  try {
    const cleanQ = query
      .replace(/\b(what|is|the|are|who|when|where|tell|me|about|please|magnus)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const searchUrl = `https://news.google.com/rss/search?q=${encodeURIComponent(
      cleanQ || query
    )}&hl=en-IN&gl=IN&ceid=IN:en`;

    const res = await fetch(searchUrl);
    const xml = await res.text();
    const matches = [
      ...xml.matchAll(
        /<item>[\s\S]*?<title><!\[CDATA\[(.*?)\]\]><\/title>[\s\S]*?<pubDate>(.*?)<\/pubDate>|<item>[\s\S]*?<title>(.*?)<\/title>[\s\S]*?<pubDate>(.*?)<\/pubDate>/g
      ),
    ];

    return matches
      .slice(0, 6)
      .map((m) => {
        const headline = (m[1] || m[3] || '').replace(/\s+-\s+[^-]+$/, '').trim();
        const date = (m[2] || m[4] || '').replace(/\s+\+0000$/, '').trim();
        return headline ? `- ${headline} (${date})` : '';
      })
      .filter(Boolean)
      .join('\n');
  } catch {
    return '';
  }
}

// Health Check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ONLINE', cloudConnected });
});

// Unlock Endpoint
app.post('/api/unlock', async (req, res) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({
      unlocked: false,
      error: 'Voice or passcode unrecognized. Access denied.',
    });
  }

  const memory = await loadMemory();
  const title = memory.preferredName || 'Sir';

  return res.json({
    unlocked: true,
    cloudConnected,
    preferredName: title,
    memory,
    message: `At your command, ${title}. All systems nominal.`,
  });
});

// Clear Memory Endpoint
app.post('/api/memory/clear', async (req, res) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid MAGNUS voice/typed passcode.' });
  }

  const existing = await loadMemory();
  const resetMemory = await saveMemory({
    preferredName: existing.preferredName || 'Sir',
    facts: [],
    contacts: existing.contacts || {},
    messages: [
      {
        id: `reset-${Date.now()}`,
        sender: 'MAGNUS',
        text: `Memory archive purged, ${existing.preferredName || 'Sir'}. Ready for new directives.`,
        timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      },
    ],
  });

  return res.json({ memory: resetMemory });
});

// Main Neural Directive & System Action Route
app.post('/api/chat', async (req, res) => {
  if (!isAuthorized(req)) {
    return res.status(401).json({ error: 'Unauthorized: Invalid MAGNUS voice/typed passcode.' });
  }

  const message = String(req.body?.message || '').trim();
  const attachment = req.body?.attachment || null;

  if (!message && !attachment) {
    return res.status(400).json({ error: 'Empty directive received.' });
  }

  const memory = await loadMemory();
  const title = memory.preferredName || 'Sir';
  const nowStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

  try {
    // 0A. Attached PDF / Image Multimodal Analysis
    if (attachment && attachment.base64 && attachment.mimeType) {
      const userPrompt =
        message || `Analyze and summarize the attached document (${attachment.name}).`;
      const systemInstruction = `You are M.A.G.N.U.S., a sharp, intelligent AI assistant for Aparajith S. Address the user as "${title}". Analyze the attached file clearly and concisely.`;

      const contents = [
        {
          role: 'user',
          parts: [
            {
              inlineData: {
                data: attachment.base64,
                mimeType: attachment.mimeType,
              },
            },
            { text: userPrompt },
          ],
        },
      ];

      const reply = await generateTextWithFallback(contents, systemInstruction, 650, false);
      const userLog = `[Attached: ${attachment.name}] ${userPrompt}`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: userLog, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: null,
        display: buildDisplayPayload({
          kind: 'ANSWER',
          title: attachment.name,
          subtitle: 'File Analysis',
          body: reply,
        }),
      });
    }

    // 0B. Image Generation
    const imageGenMatch = message.match(
      /^(?:generate|create|make|draw|render|show|display)\s+(?:me\s+)?(?:an?\s+)?(?:image|picture|photo|illustration|artwork|wallpaper)\s+(?:of|showing|with)?\s*(.+)$/i
    );
    if (imageGenMatch) {
      const visualPrompt = imageGenMatch[1].trim();
      const imageDataUrl = await generateMagnusImage(visualPrompt);
      const reply = `Visual rendered for "${visualPrompt}", ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: {
          type: 'SHOW_IMAGE',
          dataUrl: imageDataUrl,
          filename: `magnus-${Date.now()}.png`,
          label: visualPrompt,
        },
        display: buildDisplayPayload({
          kind: 'IMAGE',
          title: visualPrompt,
          subtitle: 'Generated Visual',
          body: reply,
          url: imageDataUrl,
          label: visualPrompt,
        }),
      });
    }

    // 0C. PDF Document Creation
    const pdfCreateMatch = message.match(
      /^(?:create|generate|make|write|build)\s+(?:a\s+)?pdf\s+(?:document\s+|report\s+|notes\s+|summary\s+)?(?:on|about|for|of)?\s*(.+)$/i
    );
    if (pdfCreateMatch) {
      const topic = pdfCreateMatch[1].trim();
      const pdfContentPrompt = `Write a well-structured, comprehensive document titled "${topic}". Use clear section headings (##) and concise bullet points (-) or paragraphs. Do not include conversational filler.`;
      const docText = await generateTextWithFallback(
        pdfContentPrompt,
        'You are an executive technical writer creating clean, structured PDF reports.',
        900,
        false
      );
      const pdfDataUrl = await createPdfBase64(topic.toUpperCase(), docText);
      const safeFileName = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.pdf`;
      const reply = `PDF document on "${topic}" synthesized and ready for download, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: {
          type: 'DOWNLOAD_FILE',
          fileKind: 'PDF',
          dataUrl: pdfDataUrl,
          filename: safeFileName,
          label: topic,
        },
        display: buildDisplayPayload({
          kind: 'FILE',
          title: safeFileName,
          subtitle: 'PDF Ready',
          body: reply,
          url: pdfDataUrl,
          label: topic,
        }),
      });
    }

    // 0D. PowerPoint (.pptx) Presentation Creation
    const pptCreateMatch = message.match(
      /^(?:create|generate|make|build|prepare)\s+(?:a\s+)?(?:ppt|pptx|powerpoint|presentation|slides|deck)\s+(?:on|about|for|of)?\s*(.+)$/i
    );
    if (pptCreateMatch) {
      const topic = pptCreateMatch[1].trim();
      const slidePrompt = `Create a 6-slide presentation on "${topic}". Return ONLY a valid JSON array of objects, where each object has "title" (string) and "bullets" (array of 3 to 4 concise strings). Do not wrap in markdown or include extra commentary.`;
      const rawSlides = await generateTextWithFallback(
        slidePrompt,
        'You output strictly valid JSON arrays for presentation slide decks.',
        1000,
        false
      );
      const pptxDataUrl = await createPptxBase64(topic, rawSlides);
      const safeFileName = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.pptx`;
      const reply = `PowerPoint presentation on "${topic}" generated and ready for download, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: {
          type: 'DOWNLOAD_FILE',
          fileKind: 'PPTX',
          dataUrl: pptxDataUrl,
          filename: safeFileName,
          label: topic,
        },
        display: buildDisplayPayload({
          kind: 'FILE',
          title: safeFileName,
          subtitle: 'PPTX Ready',
          body: reply,
          url: pptxDataUrl,
          label: topic,
        }),
      });
    }

    // 0E. Word (.docx) Document Creation
    const docxCreateMatch = message.match(
      /^(?:create|generate|make|write|build)\s+(?:a\s+)?(?:word\s+doc(?:ument)?|docx|word\s+file)\s+(?:on|about|for|of)?\s*(.+)$/i
    );
    if (docxCreateMatch) {
      const topic = docxCreateMatch[1].trim();
      const docPrompt = `Write a well-structured document titled "${topic}". Use clear section headings (##) and concise bullet points (-) or paragraphs. Do not include conversational filler.`;
      const docText = await generateTextWithFallback(
        docPrompt,
        'You are an executive technical writer creating structured Word documents.',
        900,
        false
      );
      const docxDataUrl = await createDocxBase64(topic.toUpperCase(), docText);
      const safeFileName = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.docx`;
      const reply = `Word document on "${topic}" synthesized and ready for download, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: {
          type: 'DOWNLOAD_FILE',
          fileKind: 'DOCX',
          dataUrl: docxDataUrl,
          filename: safeFileName,
          label: topic,
        },
        display: buildDisplayPayload({
          kind: 'FILE',
          title: safeFileName,
          subtitle: 'DOCX Ready',
          body: reply,
          url: docxDataUrl,
          label: topic,
        }),
      });
    }

    // 0F. Excel (.xlsx) & CSV (.csv) Spreadsheet Creation
    const sheetCreateMatch = message.match(
      /^(?:create|generate|make|build)\s+(?:an?\s+)?(excel|xlsx|spreadsheet|csv)\s+(?:sheet\s+|file\s+|table\s+|tracker\s+)?(?:on|about|for|of)?\s*(.+)$/i
    );
    if (sheetCreateMatch) {
      const formatToken = sheetCreateMatch[1].toLowerCase();
      const isCsv = formatToken === 'csv';
      const topic = sheetCreateMatch[2].trim();

      const tablePrompt = `Generate a realistic, structured dataset for "${topic}". Return ONLY a valid JSON array of 10 to 15 flat objects with consistent keys (columns). Do not include markdown fences or extra text.`;
      const rawJson = await generateTextWithFallback(
        tablePrompt,
        'You output strictly valid JSON arrays of flat row objects for spreadsheets.',
        1100,
        false
      );
      const rows = parseTableRows(rawJson);

      const fileDataUrl = isCsv
        ? createCsvBase64(rows)
        : await createXlsxBase64(topic, rows);
      const ext = isCsv ? 'csv' : 'xlsx';
      const safeFileName = `${topic.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 32)}.${ext}`;
      const reply = `${isCsv ? 'CSV dataset' : 'Excel workbook'} for "${topic}" generated and ready for download, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply,
        memory: updated,
        action: {
          type: 'DOWNLOAD_FILE',
          fileKind: isCsv ? 'CSV' : 'XLSX',
          dataUrl: fileDataUrl,
          filename: safeFileName,
          label: topic,
        },
        display: buildDisplayPayload({
          kind: 'FILE',
          title: safeFileName,
          subtitle: `${ext.toUpperCase()} Ready`,
          body: reply,
          url: fileDataUrl,
          label: topic,
        }),
      });
    }

    // 1. Instant Daily Briefing / Status Report
    if (
      /\b(brief me|morning briefing|daily briefing|status report|give me a briefing)\b/i.test(
        message
      )
    ) {
      const briefingText = await buildDailyBriefing(title, memory.facts || []);
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: briefingText, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({
        reply: briefingText,
        memory: updated,
        action: null,
        display: buildDisplayPayload({
          kind: 'ANSWER',
          title: 'Daily Briefing',
          subtitle: 'Live Status',
          body: briefingText,
        }),
      });
    }

    // 1B. Zero-Quota Live News / Latest Updates (Google News RSS)
    const newsMatch = message.match(
      /^(?:latest|today'?s|live|recent|top|get|show)?\s*(?:news|headlines|updates)(?:\s+(?:on|about|for|in)\s+(.+))?$/i
    );
    if (
      newsMatch ||
      /\b(latest news|today'?s news|top headlines|breaking news|what'?s happening)\b/i.test(message)
    ) {
      const topic = newsMatch?.[1]?.trim() || '';
      const headlines = await fetchLiveNewsRss(topic);
      const reply =
        headlines.length > 0
          ? headlines.map((h, i) => `${i + 1}. ${h}`).join('\n')
          : `Couldn't fetch live headlines${topic ? ` for "${topic}"` : ''} right now, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);

      return res.json({
        reply:
          headlines.length > 0
            ? `Here are the latest${topic ? ` ${topic}` : ''} headlines, ${title}.`
            : reply,
        memory: updated,
        action: null,
        display: buildDisplayPayload({
          kind: 'ANSWER',
          title: topic ? `Latest Updates — ${topic}` : 'Latest Headlines',
          subtitle: 'Live RSS Feed (0 API Quota)',
          body: reply,
        }),
      });
    }

    // 2. Live City Weather Query (falls back to DEFAULT_CITY if no city is named)
    const weatherMatch =
      message.match(
        /(?:weather|temperature|forecast|climate)\s+(?:in|at|for|of)\s+([a-zA-Z\s,.-]{2,45})[?!.]*$/i
      ) ||
      message.match(/^([a-zA-Z\s,.-]{2,45})\s+(?:weather|temperature|forecast)[?!.]*$/i);

    if (weatherMatch) {
      const city = weatherMatch[1].replace(/\b(today|now|currently|right now)\b/gi, '').trim();
      if (city.length >= 2) {
        const weatherReply = await getCityWeatherReport(city, title);
        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: weatherReply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);
        return res.json({
          reply: weatherReply,
          memory: updated,
          action: null,
          display: buildDisplayPayload({
            kind: 'WEATHER',
            title: `Weather — ${city}`,
            subtitle: 'Live Telemetry',
            body: weatherReply,
          }),
        });
      }
    }

    if (/\b(weather|temperature|forecast)\b/i.test(message)) {
      const weatherReply = await getCityWeatherReport(DEFAULT_CITY, title);
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: weatherReply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({
        reply: weatherReply,
        memory: updated,
        action: null,
        display: buildDisplayPayload({
          kind: 'WEATHER',
          title: `Weather — ${DEFAULT_CITY}`,
          subtitle: 'Live Telemetry',
          body: weatherReply,
        }),
      });
    }

    // 3. Dynamic Title / Name Preference
    const nameMatch = message.match(/^(?:please\s+)?call\s+me\s+([a-zA-Z0-9 _-]{2,25})$/i);
    if (nameMatch) {
      const newTitle = nameMatch[1].trim();
      memory.preferredName = newTitle;
      const reply = `Understood, ${newTitle}. I will address you as ${newTitle} across all sessions.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    // 4. Explicit Fact Memory
    const rememberMatch = message.match(/^remember\s+(?:that\s+)?(.+)$/i);
    if (rememberMatch) {
      const fact = rememberMatch[1].trim();
      memory.facts = [...(memory.facts || []), fact];
      const reply = `Committed to cloud memory, ${title}: "${fact}".`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    // 5. Save Contact
    const saveContactMatch = message.match(
      /^save\s+contact\s+([a-zA-Z0-9 _-]+?)\s+(\+?[0-9\s-]{7,18})$/i
    );
    if (saveContactMatch) {
      const contactName = saveContactMatch[1].trim();
      const phone = saveContactMatch[2].replace(/[^\d+]/g, '');
      memory.contacts = { ...(memory.contacts || {}), [contactName.toLowerCase()]: phone };
      const reply = `Saved ${contactName} (${phone}) to your cloud contacts, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    // 6. Smart Calling: Native Cellular Dialer on Mobile, WhatsApp PC on Desktop
    const callMatch = message.match(/^(?:whatsapp\s+call|call|ring|dial)\s+(.+)$/i);
    if (callMatch) {
      const rawTarget = callMatch[1].trim();
      const targetKey = rawTarget.toLowerCase();
      const contactsMap = memory.contacts || {};
      const matchedKey = Object.keys(contactsMap).find(
        (k) => k.toLowerCase() === targetKey || k.toLowerCase().includes(targetKey)
      );
      const savedPhone = matchedKey ? contactsMap[matchedKey] : null;
      const digits = savedPhone ? savedPhone.replace(/\D/g, '') : rawTarget.replace(/\D/g, '');
      const formattedDigits = digits.length === 10 ? `91${digits}` : digits;
      const isMobile = req.body?.platform === 'mobile';

      if (formattedDigits.length >= 10) {
        const dialNumber = savedPhone || `+${formattedDigits}`;
        const waUrl = `https://wa.me/${formattedDigits}`;
        const reply = isMobile
          ? `Dialing ${rawTarget} on your phone, ${title}.`
          : `Opening WhatsApp communication link for ${rawTarget}, ${title}.`;

        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);

        return res.json({
          reply,
          memory: updated,
          action: isMobile
            ? { type: 'CALL_PHONE', phone: dialNumber, label: `Call: ${rawTarget}` }
            : { type: 'OPEN_URL', url: waUrl, label: `WhatsApp: ${rawTarget}` },
        });
      } else {
        const reply = `I couldn't find "${rawTarget}" in your saved contacts, ${title}. Say "Save contact ${rawTarget} <number>" first.`;
        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);
        return res.json({ reply, memory: updated, action: null });
      }
    }

    // 7. Focus Timer
    const timerMatch = message.match(
      /(?:set\s+(?:a\s+)?)?timer\s+(?:for\s+)?(\d+)\s*(second|seconds|sec|minute|minutes|min|hour|hours|hr)/i
    );
    if (timerMatch) {
      const val = parseInt(timerMatch[1], 10);
      const unit = timerMatch[2].toLowerCase();
      const multiplier =
        unit.startsWith('hour') || unit.startsWith('hr') ? 3600 : unit.startsWith('min') ? 60 : 1;
      const seconds = val * multiplier;
      const label = `${val} ${unit}`;
      const reply = `Focus timer initialized for ${label}, ${title}.`;

      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({
        reply,
        memory: updated,
        action: { type: 'TIMER', seconds, label },
      });
    }

    // 8. Windows Hardware, Folder, File, Website & System Actions
    const lower = message.toLowerCase();

    if (/\b(turn\s+off|disable)\s+wi-?fi\b/i.test(lower)) {
      await runWinCommand('netsh interface set interface "Wi-Fi" disable');
      const reply = `Wi-Fi adapter disabled, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: { type: 'APP_LAUNCHED', label: 'Wi-Fi Off' } });
    }

    if (/\b(turn\s+on|enable)\s+wi-?fi\b/i.test(lower)) {
      await runWinCommand('netsh interface set interface "Wi-Fi" enable');
      const reply = `Wi-Fi adapter enabled, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: { type: 'APP_LAUNCHED', label: 'Wi-Fi On' } });
    }

    if (/\b(turn\s+off|disable|turn\s+on|enable|open)\s+bluetooth\b/i.test(lower)) {
      await runWinCommand('start ms-settings:bluetooth');
      const reply = `Opening Bluetooth controls, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({
        reply,
        memory: updated,
        action: { type: 'APP_LAUNCHED', label: 'Bluetooth Settings' },
      });
    }

    if (/\b(volume\s+up|increase\s+volume)\b/i.test(lower)) {
      await sendMediaKey('0xAF');
      await sendMediaKey('0xAF');
      const reply = `Volume increased, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    if (/\b(volume\s+down|decrease\s+volume|lower\s+volume)\b/i.test(lower)) {
      await sendMediaKey('0xAE');
      await sendMediaKey('0xAE');
      const reply = `Volume lowered, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    if (/\b(mute|unmute)\b/i.test(lower)) {
      await sendMediaKey('0xAD');
      const reply = `Audio mute toggled, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    if (/\b(pause|play|resume)\s*(music|media|video|song)?\b/i.test(lower)) {
      await sendMediaKey('0xB3');
      const reply = `Media playback toggled, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    if (/\b(next\s+track|next\s+song|skip\s+song)\b/i.test(lower)) {
      await sendMediaKey('0xB0');
      const reply = `Skipped to the next track, ${title}.`;
      memory.messages.push(
        { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
        { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
      );
      const updated = await saveMemory(memory);
      return res.json({ reply, memory: updated, action: null });
    }

    const openMatch = message.match(/^(?:open|launch|start)\s+(.+)$/i);
    if (openMatch) {
      const target = openMatch[1].trim().toLowerCase();
      const webShortcuts = {
        youtube: 'https://www.youtube.com',
        github: 'https://github.com',
        gmail: 'https://mail.google.com',
        google: 'https://www.google.com',
        chatgpt: 'https://chatgpt.com',
        gemini: 'https://gemini.google.com',
        leetcode: 'https://leetcode.com',
        linkedin: 'https://www.linkedin.com',
      };

      if (webShortcuts[target]) {
        const reply = `Opening ${openMatch[1].trim()}, ${title}.`;
        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);
        return res.json({
          reply,
          memory: updated,
          action: { type: 'OPEN_URL', url: webShortcuts[target], label: openMatch[1].trim() },
          display: buildDisplayPayload({
            kind: 'LINK',
            title: openMatch[1].trim(),
            subtitle: 'Opened URL',
            body: reply,
            url: webShortcuts[target],
            label: openMatch[1].trim(),
          }),
        });
      }

      const userHome = os.homedir();
      const appShortcuts = {
        'vs code': 'code',
        vscode: 'code',
        'visual studio code': 'code',
        notepad: 'notepad',
        calculator: 'calc',
        terminal: 'wt',
        cmd: 'start cmd',
        whatsapp: 'start whatsapp:',
        spotify: 'start spotify:',
        settings: 'start ms-settings:',
        'file explorer': 'explorer',
        explorer: 'explorer',
        downloads: `explorer "${path.join(userHome, 'Downloads')}"`,
        'downloads folder': `explorer "${path.join(userHome, 'Downloads')}"`,
        documents: `explorer "${path.join(userHome, 'Documents')}"`,
        'documents folder': `explorer "${path.join(userHome, 'Documents')}"`,
        desktop: `explorer "${path.join(userHome, 'Desktop')}"`,
        'desktop folder': `explorer "${path.join(userHome, 'Desktop')}"`,
        pictures: `explorer "${path.join(userHome, 'Pictures')}"`,
        'pictures folder': `explorer "${path.join(userHome, 'Pictures')}"`,
        videos: `explorer "${path.join(userHome, 'Videos')}"`,
        'videos folder': `explorer "${path.join(userHome, 'Videos')}"`,
        music: `explorer "${path.join(userHome, 'Music')}"`,
        'music folder': `explorer "${path.join(userHome, 'Music')}"`,
        'magnus folder': `explorer "${path.join(userHome, 'Downloads', 'MAGNUS')}"`,
      };

      if (appShortcuts[target]) {
        await runWinCommand(appShortcuts[target]);
        const reply = `Launching ${openMatch[1].trim()}, ${title}.`;
        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);
        return res.json({
          reply,
          memory: updated,
          action: { type: 'APP_LAUNCHED', label: openMatch[1].trim() },
        });
      }

      // Specific File Search in Downloads, Documents, and Desktop
      const fileQuery = target.replace(/^file\s+/i, '').trim();
      if (fileQuery.length >= 2) {
        const foundPath = findUserFile(fileQuery);
        if (foundPath) {
          await runWinCommand(`start "" "${foundPath}"`);
          const fileName = path.basename(foundPath);
          const reply = `Opening ${fileName}, ${title}.`;
          memory.messages.push(
            { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
            { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
          );
          const updated = await saveMemory(memory);
          return res.json({
            reply,
            memory: updated,
            action: { type: 'APP_LAUNCHED', label: fileName },
          });
        }
      }

      // General Website Opener (supports "open netflix.com", "open reddit website", or "open wikipedia")
      const cleanSite = target
        .replace(/^(?:the\s+)?(?:website|site)\s+/i, '')
        .replace(/\s+(?:website|site)$/i, '')
        .trim();

      let resolvedUrl = null;
      if (/^https?:\/\//i.test(cleanSite)) {
        resolvedUrl = cleanSite;
      } else if (/^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?:\.[a-z]{2,})(?:\/.*)?$/i.test(cleanSite)) {
        resolvedUrl = `https://${cleanSite}`;
      } else if (
        /(?:website|site)$/i.test(target) ||
        /^[a-z0-9-]{2,30}$/i.test(cleanSite)
      ) {
        const domainBase = cleanSite.replace(/\s+/g, '');
        if (domainBase.length >= 2) {
          resolvedUrl = `https://www.${domainBase}.com`;
        }
      }

      if (resolvedUrl) {
        const displayLabel = cleanSite;
        const reply = `Opening ${displayLabel}, ${title}.`;
        memory.messages.push(
          { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
          { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
        );
        const updated = await saveMemory(memory);
        return res.json({
          reply,
          memory: updated,
          action: { type: 'OPEN_URL', url: resolvedUrl, label: displayLabel },
          display: buildDisplayPayload({
            kind: 'LINK',
            title: displayLabel,
            subtitle: 'Opened Website',
            body: reply,
            url: resolvedUrl,
            label: displayLabel,
          }),
        });
      }
    }

    // 9. Default: Gemini Neural Response with Zero-Quota Live Web Context
    const todayIso = new Date().toISOString().split('T')[0];
    const recentHistory = (memory.messages || [])
      .slice(-2)
      .map((m) => `${m.sender}: ${m.text}`)
      .join('\n');

    const factsContext =
      memory.facts && memory.facts.length > 0
        ? `Saved user memory facts:\n- ${memory.facts.join('\n- ')}`
        : 'No saved user facts yet.';

    const needsLiveSearch =
      /\b(who|captain|series|playing|played|president|prime minister|ceo|latest|today|yesterday|now|current|currently|recent|news|update|updates|score|scores|match|price|cost|release|released|winner|who won|2025|2026|2027|live|right now|squad|standings|rank|ranking)\b/i.test(
        message
      );

    const liveContext = needsLiveSearch ? await fetchLiveContextForQuery(message) : '';

    const systemInstruction = `You are M.A.G.N.U.S., a sleek, intelligent J.A.R.V.I.S.-style personal AI assistant built for Aparajith S.
Today's date is ${todayIso}.
Address the user as "${title}".
When "LIVE WEB CONTEXT" is provided below, trust it over your older training memory to give current, accurate answers.
Keep responses concise, sharp, natural for voice output (2 to 3 sentences unless asked for detail), and avoid heavy Markdown symbols.
Never claim you are displaying, showing, opening, or generating an image, chart, file, or screen on the user's device—if you only have text, just answer directly in words.
${factsContext}`;

    const prompt = `${
      liveContext ? `LIVE WEB CONTEXT (fetched today):\n${liveContext}\n\n` : ''
    }Recent conversation:\n${recentHistory}\n\nUSER: ${message}\nMAGNUS:`;

    const reply = await generateTextWithFallback(
      prompt,
      systemInstruction,
      needsLiveSearch ? 280 : 220,
      false // Skip Gemini's googleSearch tool to avoid Free Tier 429 limits
    );

    memory.messages.push(
      { id: `u-${Date.now()}`, sender: 'USER', text: message, timestamp: nowStr },
      { id: `m-${Date.now() + 1}`, sender: 'MAGNUS', text: reply, timestamp: nowStr }
    );
    const updated = await saveMemory(memory);

    return res.json({
      reply,
      memory: updated,
      action: null,
      display: buildDisplayPayload({
        kind: 'ANSWER',
        title: needsLiveSearch ? 'Live Briefing' : 'Neural Response',
        subtitle: message,
        body: reply,
      }),
    });
  } catch (err) {
    console.error('MAGNUS Neural Core Error:', err);
    return res.status(500).json({
      error: `Neural link disrupted: ${err.message || 'Unknown error'}`,
    });
  }
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`⚡ M.A.G.N.U.S. Neural Core listening on http://0.0.0.0:${PORT}`);
});