'use strict';

function escXml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Renders a preview snapshot (`inspectIflw` or `inspectZip` in index.js)
 * into a standalone, self-contained SVG string.
 */
function renderSnapshotSvg(snapshot, { padding = 28, idPrefix = 'cpi' } = {}) {
  if (!snapshot || !Array.isArray(snapshot.shapes) || !snapshot.shapes.length) {
    return '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="80" viewBox="0 0 240 80"><text x="16" y="44" font-family="Arial,sans-serif" font-size="13" fill="#556b82">Empty iFlow diagram</text></svg>';
  }

  const b = snapshot.bounds || { minX: 0, minY: 0, maxX: 400, maxY: 200 };
  const xs = [b.minX, b.maxX];
  const ys = [b.minY, b.maxY];
  for (const e of snapshot.edges || []) {
    for (const [px, py] of e.points || []) {
      xs.push(px);
      ys.push(py);
    }
  }

  const minX = Math.floor(Math.min(...xs) - padding);
  const minY = Math.floor(Math.min(...ys) - padding);
  const width = Math.max(240, Math.ceil(Math.max(...xs) + padding - minX));
  const height = Math.max(160, Math.ceil(Math.max(...ys) + padding - minY));

  const order = { pool: 0, lip: 0, exsub: 1, participant: 2, activity: 3, gateway: 4, start: 5, end: 5, event: 5 };
  const sorted = [...snapshot.shapes].sort((a, b2) => (order[a.kind] ?? 9) - (order[b2.kind] ?? 9));

  const parts = [];
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${minX} ${minY} ${width} ${height}" width="${width}" height="${height}" style="background:#fcfcfd;font-family:Arial,Helvetica,sans-serif">`);
  parts.push(`<defs>
    <marker id="${idPrefix}-seq" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#354b63"/></marker>
    <marker id="${idPrefix}-msg" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M 0 1 L 9 5 L 0 9 z" fill="#0070f2"/></marker>
  </defs>`);

  for (const s of sorted) {
    if (s.kind === 'pool' || s.kind === 'lip') {
      const fill = s.kind === 'lip' ? '#f8fafc' : '#ffffff';
      const headerFill = s.kind === 'lip' ? '#edf2f7' : '#e6f0fc';
      const stroke = s.kind === 'lip' ? '#64748b' : '#4a6b8a';
      const label = (s.kind === 'lip' ? 'LIP: ' : '') + (s.name || s.bpmnId);
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="${escXml(s.kind)}">`);
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="5" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`);
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.width}" height="28" rx="5" fill="${headerFill}" stroke="${stroke}" stroke-width="1"/>`);
      parts.push(`<text x="${s.x + 10}" y="${s.y + 18}" font-size="12" font-weight="700" fill="#1d2d3e">${escXml(label)}</text>`);
      parts.push('</g>');
    } else if (s.kind === 'exsub') {
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="exsub">`);
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="5" fill="#fff7f6" stroke="#d93829" stroke-width="1.5" stroke-dasharray="5 3"/>`);
      parts.push(`<text x="${s.x + 10}" y="${s.y + 18}" font-size="11" font-weight="700" fill="#9f2419">${escXml(s.name || 'Exception Subprocess')}</text>`);
      parts.push('</g>');
    } else if (s.kind === 'participant') {
      const role = (s.badge || 'Participant').toUpperCase();
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="participant">`);
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="5" fill="#f1f5f9" stroke="#475569" stroke-width="1.5"/>`);
      parts.push(`<text x="${s.x + s.width / 2}" y="${s.y + 20}" text-anchor="middle" font-size="10" font-weight="700" fill="#0070f2">${escXml(role)}</text>`);
      parts.push(`<text x="${s.x + s.width / 2}" y="${s.y + s.height / 2 + 6}" text-anchor="middle" font-size="11" font-weight="600" fill="#1e293b">${escXml((s.name || s.bpmnId).slice(0, 15))}</text>`);
      parts.push('</g>');
    } else if (s.kind === 'activity') {
      const lines = s.wrappedLines?.length ? s.wrappedLines : [s.name || s.bpmnId];
      const startY = s.y + (s.height - lines.length * 13) / 2 + (s.badge ? 14 : 10);
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="activity">`);
      parts.push(`<rect x="${s.x}" y="${s.y}" width="${s.width}" height="${s.height}" rx="6" fill="#ffffff" stroke="#0070f2" stroke-width="1.5"/>`);
      if (s.badge) {
        parts.push(`<text x="${s.x + s.width / 2}" y="${s.y + 13}" text-anchor="middle" font-size="9" font-weight="700" fill="#556b82">${escXml(s.badge.slice(0, 22))}</text>`);
      }
      lines.forEach((line, i) => {
        parts.push(`<text x="${s.x + s.width / 2}" y="${startY + i * 13}" text-anchor="middle" font-size="11" fill="#1d2d3e">${escXml(line)}</text>`);
      });
      parts.push('</g>');
    } else if (s.kind === 'gateway') {
      const cx = s.x + s.width / 2;
      const cy = s.y + s.height / 2;
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="gateway">`);
      parts.push(`<polygon points="${cx},${s.y} ${s.x + s.width},${cy} ${cx},${s.y + s.height} ${s.x},${cy}" fill="#fffbeb" stroke="#d97706" stroke-width="1.8"/>`);
      parts.push(`<text x="${cx}" y="${cy + 4}" text-anchor="middle" font-size="12" font-weight="700" fill="#b45309">×</text>`);
      parts.push('</g>');
    } else {
      const cx = s.x + s.width / 2;
      const cy = s.y + s.height / 2;
      const r = Math.min(s.width, s.height) / 2;
      const fill = s.kind === 'end' ? '#fef2f2' : '#ecfdf5';
      const stroke = s.kind === 'end' ? '#dc2626' : '#059669';
      const sw = s.kind === 'end' ? 2.5 : 1.5;
      parts.push(`<g data-bpmn-id="${escXml(s.bpmnId)}" data-kind="${escXml(s.kind)}">`);
      parts.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`);
      parts.push('</g>');
    }
  }

  for (const e of snapshot.edges || []) {
    if (!e.points?.length) continue;
    const d = e.points.map(([x, y], i) => `${i === 0 ? 'M' : 'L'}${x},${y}`).join(' ');
    const isMsg = e.kind === 'message';
    const stroke = isMsg ? '#0070f2' : '#354b63';
    const dash = isMsg ? ' stroke-dasharray="5 4"' : '';
    const marker = `url(#${idPrefix}-${isMsg ? 'msg' : 'seq'})`;
    parts.push(`<g data-bpmn-id="${escXml(e.bpmnId)}" data-kind="${escXml(e.kind)}">`);
    parts.push(`<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.5"${dash} marker-end="${marker}"/>`);
    const label = e.name || e.adapter;
    if (label && e.points.length >= 2) {
      const mid = Math.floor((e.points.length - 1) / 2);
      const mx = (e.points[mid][0] + e.points[mid + 1][0]) / 2;
      const my = (e.points[mid][1] + e.points[mid + 1][1]) / 2;
      parts.push(`<text x="${mx}" y="${my - 6}" text-anchor="middle" font-size="10" fill="#475569">${escXml(label)}</text>`);
    }
    parts.push('</g>');
  }

  parts.push('</svg>');
  return parts.join('');
}

module.exports = {
  renderSnapshotSvg
};
