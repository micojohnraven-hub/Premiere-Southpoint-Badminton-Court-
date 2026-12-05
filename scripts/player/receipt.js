// ─── CONSTANTS ───
const RECEIPT_WIDTH = 600;
const RECEIPT_SCALE = 2;
const WORKING_HEIGHT = 2000;
const PAD = 36;
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const COLORS = {
    ink: '#111827',
    muted: '#6b7280',
    line: '#d1d5db',
    brand: '#166534'
};

const TONES = {
    green: { main: '#15803d', soft: '#f0fdf4', line: '#86efac' },
    amber: { main: '#b45309', soft: '#fffbeb', line: '#fcd34d' },
    blue: { main: '#1d4ed8', soft: '#eff6ff', line: '#93c5fd' }
};

const SETTLED_STATUSES = ['confirmed', 'playing', 'completed'];

// ─── FORMAT HELPERS ───
function roundMoney(value) {
    return Math.round(value * 100) / 100;
}

function formatPeso(value) {
    return `₱${Number(value).toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    })}`;
}

function formatDateLabel(dateStr) {
    const date = new Date(`${dateStr}T00:00:00`);
    if (Number.isNaN(date.getTime())) return String(dateStr);

    return date.toLocaleDateString('en-US', {
        weekday: 'long',
        year: 'numeric',
        month: 'long',
        day: 'numeric'
    });
}

function formatIssuedAt(date = new Date()) {
    return date.toLocaleString('en-US', {
        timeZone: 'Asia/Manila',
        year: 'numeric',
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    });
}

function escapeHtml(value) {
    return String(value)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function getReceiptNumber(reservationId) {
    if (reservationId) {
        return `SP-${String(reservationId).replace(/-/g, '').slice(0, 8).toUpperCase()}`;
    }
    return `SP-${Date.now().toString(36).toUpperCase()}`;
}

// ─── RECEIPT MODEL ───
function describeReservation(r) {
    const total = Number(r.total_amount) || 0;
    const isEwallet = r.payment_method === 'E-wallet';
    const isDP = isEwallet && r.payment_type === 'dp';
    const status = r.status || (isEwallet ? 'pending_verification' : 'pending');
    const isSettled = SETTLED_STATUSES.includes(status);

    let paid = 0;

    if (isEwallet) {
        const online = isDP
            ? (r.amount_due_now != null ? Number(r.amount_due_now) : roundMoney(total * 0.5))
            : total;
        paid = online + (isDP && r.balance_paid ? roundMoney(total - online) : 0);
    } else if (isSettled) {
        paid = total;
    }

    paid = Math.min(roundMoney(paid), total);
    const balance = roundMoney(total - paid);

    let banner;
    if (isEwallet && status === 'pending_verification') {
        banner = { tone: 'amber', title: 'PAYMENT SUBMITTED', sub: 'Waiting for staff to verify your payment' };
    } else if (isEwallet && isSettled) {
        banner = balance > 0
            ? { tone: 'green', title: 'PAYMENT VERIFIED', sub: `Remaining balance of ${formatPeso(balance)} is paid at the counter` }
            : { tone: 'green', title: 'PAID IN FULL', sub: 'Your payment has been verified' };
    } else if (!isEwallet && isSettled) {
        banner = { tone: 'green', title: 'PAYMENT RECEIVED', sub: 'Cash received at the counter' };
    } else {
        banner = { tone: 'blue', title: 'SLOT RESERVED', sub: 'Please pay at the counter' };
    }

    let paidNote = '';
    if (paid > 0) {
        if (isEwallet) {
            paidNote = status === 'pending_verification'
                ? 'Online payment · awaiting verification'
                : 'Online payment · verified';
        } else {
            paidNote = 'Cash · received';
        }
    }

    const hero = paid > 0
        ? { label: 'AMOUNT PAID', value: formatPeso(paid), note: paidNote, tone: 'green' }
        : { label: 'AMOUNT TO PAY AT THE COUNTER', value: formatPeso(total), note: 'Cash payment', tone: 'blue' };

    const notes = [];

    if (isEwallet && status === 'pending_verification') {
        notes.push('Your reservation is confirmed once staff verifies your payment. Please keep this receipt.');
    }

    if (isEwallet && balance > 0) {
        notes.push(`Please pay the remaining balance of ${formatPeso(balance)} at the counter before your session starts.`);
    }

    if (!isEwallet && !isSettled) {
        notes.push(`Please pay ${formatPeso(total)} at the counter to secure your slot.`);
    }

    notes.push('Please arrive 10 to 15 minutes before your booked time. No refund and no extension.');

    const duration = Number(r.duration_hours);
    const receiptNo = r.receipt_no || getReceiptNumber(r.id);

    const detailRows = [
        { label: 'Receipt No.', value: receiptNo },
        { label: 'Date issued', value: formatIssuedAt() },
        { label: 'Player', value: r.player_name || 'Player' },
        { label: 'Court', value: r.court_name || 'Court' },
        { label: 'Date', value: formatDateLabel(r.reservation_date) },
        { label: 'Time', value: `${r.start_time} – ${r.end_time}` }
    ];

    if (duration > 0) {
        detailRows.push({ label: 'Duration', value: `${duration} hour${duration > 1 ? 's' : ''}` });
    }

    detailRows.push({ label: 'Payment method', value: isEwallet ? 'E-Wallet (GCash / Maya)' : 'Cash' });

    if (isEwallet) {
        detailRows.push({ label: 'Payment option', value: isDP ? 'Down Payment (50%)' : 'Full Payment' });
    }

    if (r.reference_number) {
        detailRows.push({ label: 'Reference no.', value: r.reference_number });
    }

    const summaryRows = [
        { label: 'Total amount', value: formatPeso(total) },
        { label: 'Amount paid', value: formatPeso(paid), tone: paid > 0 ? 'green' : null },
        {
            label: 'Remaining balance',
            value: balance > 0 ? formatPeso(balance) : `${formatPeso(0)} · fully paid`,
            tone: balance > 0 ? 'amber' : 'green'
        }
    ];

    return { banner, hero, detailRows, summaryRows, notes };
}

// ─── HTML RECEIPT ───
export function buildReceiptHtml(reservation) {
    const model = describeReservation(reservation);
    const statusTone = TONES[model.banner.tone];
    const heroTone = TONES[model.hero.tone];

    const rowHtml = ({ label, value, tone }) => `
        <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;padding:9px 0;border-bottom:1px dashed ${COLORS.line};">
            <span style="color:${COLORS.muted};font-size:13px;">${escapeHtml(label)}</span>
            <span style="color:${tone ? TONES[tone].main : COLORS.ink};font-size:14px;font-weight:600;text-align:right;word-break:break-word;">${escapeHtml(value)}</span>
        </div>`;

    const sectionTitle = (text) => `
        <div style="font-size:11px;font-weight:700;color:${COLORS.muted};margin:20px 0 2px;">${escapeHtml(text)}</div>`;

    return `
        <div style="font-family:${FONT};background:#ffffff;color:${COLORS.ink};border:1px solid #e5e7eb;border-radius:14px;overflow:hidden;text-align:left;">
            <div style="background:${COLORS.brand};color:#ffffff;text-align:center;padding:18px 16px;">
                <div style="font-weight:800;font-size:18px;">PREMIERE SOUTHPOINT</div>
                <div style="font-weight:600;font-size:12px;margin-top:2px;">BADMINTON COURT</div>
                <div style="font-size:12px;margin-top:6px;">Reservation Receipt</div>
            </div>

            <div style="padding:20px 22px 8px;">
                <div style="text-align:center;">
                    <span style="display:inline-block;padding:6px 16px;border-radius:999px;background:${statusTone.soft};border:1.5px solid ${statusTone.line};color:${statusTone.main};font-weight:800;font-size:13px;">${escapeHtml(model.banner.title)}</span>
                    <div style="font-size:13px;margin-top:8px;">${escapeHtml(model.banner.sub)}</div>
                </div>

                <div style="text-align:center;margin:22px 0 8px;">
                    <div style="font-size:12px;font-weight:800;color:${heroTone.main};">${escapeHtml(model.hero.label)}</div>
                    <div style="font-size:40px;font-weight:800;line-height:1.15;color:${heroTone.main};">${escapeHtml(model.hero.value)}</div>
                    <div style="font-size:13px;color:${COLORS.muted};min-height:18px;">${escapeHtml(model.hero.note)}</div>
                </div>

                ${sectionTitle('RECEIPT DETAILS')}
                ${model.detailRows.map(rowHtml).join('')}

                ${sectionTitle('PAYMENT SUMMARY')}
                ${model.summaryRows.map(rowHtml).join('')}

                ${sectionTitle('IMPORTANT')}
                <ul style="margin:8px 0 0;padding-left:18px;font-size:12.5px;line-height:1.55;">
                    ${model.notes.map(note => `<li style="margin-bottom:6px;">${escapeHtml(note)}</li>`).join('')}
                </ul>
            </div>

            <div style="border-top:1px dashed ${COLORS.line};margin:8px 22px 0;padding:14px 0 18px;text-align:center;font-size:12px;color:${COLORS.muted};">
                Thank you for booking with Premiere Southpoint Badminton Court.
            </div>
        </div>`;
}

// ─── DRAW HELPERS ───
function roundedRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.arcTo(x + w, y, x + w, y + r, r);
    ctx.lineTo(x + w, y + h - r);
    ctx.arcTo(x + w, y + h, x + w - r, y + h, r);
    ctx.lineTo(x + r, y + h);
    ctx.arcTo(x, y + h, x, y + h - r, r);
    ctx.lineTo(x, y + r);
    ctx.arcTo(x, y, x + r, y, r);
    ctx.closePath();
}

function wrapText(ctx, text, maxWidth) {
    const words = String(text).split(/\s+/).filter(Boolean);
    const lines = [];
    let current = '';

    const splitLongWord = (word) => {
        let chunk = '';
        for (const char of word) {
            if (ctx.measureText(chunk + char).width > maxWidth && chunk) {
                lines.push(chunk);
                chunk = char;
            } else {
                chunk += char;
            }
        }
        return chunk;
    };

    words.forEach(word => {
        const candidate = current ? `${current} ${word}` : word;

        if (ctx.measureText(candidate).width <= maxWidth) {
            current = candidate;
            return;
        }

        if (current) lines.push(current);

        current = ctx.measureText(word).width > maxWidth ? splitLongWord(word) : word;
    });

    if (current) lines.push(current);
    return lines.length ? lines : [''];
}

function drawDashedLine(ctx, y, width) {
    ctx.save();
    ctx.strokeStyle = COLORS.line;
    ctx.lineWidth = 1;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    ctx.moveTo(PAD, y);
    ctx.lineTo(width - PAD, y);
    ctx.stroke();
    ctx.restore();
}

function drawSectionTitle(ctx, text, y, width) {
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `700 11px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(text, PAD, y);
    drawDashedLine(ctx, y + 20, width);
    return y + 32;
}

function drawRow(ctx, label, value, y, width, color = COLORS.ink) {
    const right = width - PAD;
    const valueMaxWidth = width - PAD * 2 - 150;

    ctx.textBaseline = 'top';
    ctx.textAlign = 'left';
    ctx.font = `13px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(label, PAD, y + 1);

    ctx.textAlign = 'right';
    ctx.font = `600 14px ${FONT}`;
    ctx.fillStyle = color;

    const lines = wrapText(ctx, value, valueMaxWidth);
    lines.forEach((line, index) => ctx.fillText(line, right, y + index * 20));

    return y + lines.length * 20 + 8;
}

function drawHeader(ctx, width) {
    const height = 96;

    ctx.fillStyle = COLORS.brand;
    ctx.fillRect(0, 0, width, height);

    ctx.fillStyle = '#ffffff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `700 21px ${FONT}`;
    ctx.fillText('PREMIERE SOUTHPOINT', width / 2, 18);
    ctx.font = `600 13px ${FONT}`;
    ctx.fillText('BADMINTON COURT', width / 2, 45);
    ctx.font = `13px ${FONT}`;
    ctx.fillText('Reservation Receipt', width / 2, 68);

    return height + 26;
}

function drawStatus(ctx, width, y, banner) {
    const tone = TONES[banner.tone];

    ctx.font = `800 13px ${FONT}`;
    const pillWidth = ctx.measureText(banner.title).width + 40;
    const pillHeight = 32;
    const pillX = (width - pillWidth) / 2;

    roundedRectPath(ctx, pillX, y, pillWidth, pillHeight, 16);
    ctx.fillStyle = tone.soft;
    ctx.fill();
    ctx.strokeStyle = tone.line;
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.fillStyle = tone.main;
    ctx.font = `800 13px ${FONT}`;
    ctx.fillText(banner.title, width / 2, y + 9);

    ctx.fillStyle = COLORS.ink;
    ctx.font = `13px ${FONT}`;
    const subLines = wrapText(ctx, banner.sub, width - PAD * 2);
    subLines.forEach((line, index) => ctx.fillText(line, width / 2, y + pillHeight + 12 + index * 18));

    return y + pillHeight + 12 + subLines.length * 18 + 26;
}

function drawHero(ctx, width, y, hero) {
    const tone = TONES[hero.tone];

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';

    ctx.font = `800 12px ${FONT}`;
    ctx.fillStyle = tone.main;
    ctx.fillText(hero.label, width / 2, y);

    ctx.font = `800 46px ${FONT}`;
    ctx.fillText(hero.value, width / 2, y + 20);

    ctx.font = `13px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText(hero.note, width / 2, y + 80);

    return y + 80 + 18 + 24;
}

function drawNotes(ctx, width, y, notes) {
    y = drawSectionTitle(ctx, 'IMPORTANT', y, width);

    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.font = `12.5px ${FONT}`;
    ctx.fillStyle = COLORS.ink;

    notes.forEach(note => {
        const lines = wrapText(ctx, note, width - PAD * 2 - 16);
        lines.forEach((line, index) => {
            if (index === 0) ctx.fillText('•', PAD, y);
            ctx.fillText(line, PAD + 16, y);
            y += 18;
        });
        y += 6;
    });

    return y + 6;
}

function drawFooter(ctx, width, y) {
    drawDashedLine(ctx, y, width);

    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    ctx.font = `12px ${FONT}`;
    ctx.fillStyle = COLORS.muted;
    ctx.fillText('Thank you for booking with Premiere Southpoint Badminton Court.', width / 2, y + 14);

    return y + 40;
}

// ─── RECEIPT CANVAS ───
export function buildReceiptCanvas(reservation) {
    const model = describeReservation(reservation);
    const width = RECEIPT_WIDTH;

    const working = document.createElement('canvas');
    working.width = width * RECEIPT_SCALE;
    working.height = WORKING_HEIGHT * RECEIPT_SCALE;

    const ctx = working.getContext('2d');
    ctx.scale(RECEIPT_SCALE, RECEIPT_SCALE);
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, WORKING_HEIGHT);

    let y = drawHeader(ctx, width);

    y = drawStatus(ctx, width, y, model.banner);
    y = drawHero(ctx, width, y, model.hero);

    y = drawSectionTitle(ctx, 'RECEIPT DETAILS', y, width);
    model.detailRows.forEach(row => {
        y = drawRow(ctx, row.label, row.value, y, width);
    });
    y += 12;

    y = drawSectionTitle(ctx, 'PAYMENT SUMMARY', y, width);
    model.summaryRows.forEach(row => {
        y = drawRow(ctx, row.label, row.value, y, width, row.tone ? TONES[row.tone].main : COLORS.ink);
    });
    y += 12;

    y = drawNotes(ctx, width, y, model.notes);
    y = drawFooter(ctx, width, y);

    const finalHeight = Math.ceil(y);

    const output = document.createElement('canvas');
    output.width = width * RECEIPT_SCALE;
    output.height = finalHeight * RECEIPT_SCALE;

    const outputCtx = output.getContext('2d');
    outputCtx.fillStyle = '#ffffff';
    outputCtx.fillRect(0, 0, output.width, output.height);
    outputCtx.drawImage(
        working,
        0, 0, output.width, output.height,
        0, 0, output.width, output.height
    );

    return output;
}

// ─── PDF ───
export function buildReceiptPdf(canvas) {
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    const binary = atob(dataUrl.split(',')[1]);
    const jpegBytes = new Uint8Array(binary.length);

    for (let i = 0; i < binary.length; i++) {
        jpegBytes[i] = binary.charCodeAt(i);
    }

    const encoder = new TextEncoder();
    const imageWidth = canvas.width;
    const imageHeight = canvas.height;
    const pageWidth = 400;
    const pageHeight = Math.round((pageWidth * imageHeight) / imageWidth);

    const chunks = [];
    const offsets = [];
    let length = 0;

    const push = (part) => {
        const bytes = typeof part === 'string' ? encoder.encode(part) : part;
        chunks.push(bytes);
        length += bytes.length;
    };

    const content = `q ${pageWidth} 0 0 ${pageHeight} 0 0 cm /Im0 Do Q`;

    push('%PDF-1.4\n');

    offsets[1] = length;
    push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

    offsets[2] = length;
    push('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n');

    offsets[3] = length;
    push(`3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageWidth} ${pageHeight}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`);

    offsets[4] = length;
    push(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${imageWidth} /Height ${imageHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`);
    push(jpegBytes);
    push('\nendstream\nendobj\n');

    offsets[5] = length;
    push(`5 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);

    const xrefStart = length;
    let xref = 'xref\n0 6\n0000000000 65535 f \n';
    for (let i = 1; i <= 5; i++) {
        xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    push(xref);
    push(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`);

    return new Blob(chunks, { type: 'application/pdf' });
}

// ─── DOWNLOAD ───
export function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');

    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();

    setTimeout(() => URL.revokeObjectURL(url), 1500);
}