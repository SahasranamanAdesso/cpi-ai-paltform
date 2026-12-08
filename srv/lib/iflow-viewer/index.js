'use strict';

/*
 * Read-only iFlow viewer for the platform backend.
 *
 * Parses an .iflw (BPMN2 XML) or a .zip and returns the SVG diagram, a
 * shape/edge snapshot and the .iflw XML. Nothing here changes coordinates,
 * rearranges a diagram or writes a file: the layout comes from
 * @cpi-ai/compiler, which arranges every ZIP at build time.
 *
 * Adapted from the cpi-ai-viewer project's read-only engine (src/engine).
 */

const AdmZip = require('adm-zip');
const path = require('path');
const { parseIflwToModel, buildPreviewSnapshot } = require('./engine/bpmn-adapter');
const { renderSnapshotSvg } = require('./engine/svg-renderer');

// Same label-wrapping default the compiler's diagram uses (2 lines per step)
const PREVIEW_CONFIG = Object.freeze({ maxLines: 2 });

function toBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof Uint8Array) return Buffer.from(input);
  throw new Error('Expected a Buffer with the ZIP archive.');
}

function safeName(fileName, fallback) {
  return String(fileName || fallback).replace(/[^a-zA-Z0-9._-]/g, '_');
}

/**
 * Reads one .iflw XML string.
 * Returns { snapshot, svg, xml }; xml is the input text, unchanged.
 * Throws if the XML is not a BPMN2 definitions document.
 */
function inspectIflw(xmlText, { includeSvg = true } = {}) {
  if (typeof xmlText !== 'string' || !xmlText.trim()) {
    throw new Error('Missing .iflw XML.');
  }
  const parsed = parseIflwToModel(xmlText);
  const snapshot = buildPreviewSnapshot(parsed.model.contents, parsed, PREVIEW_CONFIG);

  return {
    snapshot,
    svg: includeSvg ? renderSnapshotSvg(snapshot, { idPrefix: 'view' }) : null,
    xml: xmlText
  };
}

/**
 * Reads every .iflw inside a ZIP. The ZIP buffer is never modified.
 * Returns { fileName, iflowCount, preservedFilesCount, iflows: [{ path, name, snapshot, svg, xml }] }.
 */
function inspectZip(zipInput, { fileName = 'flow.zip', includeSvg = true } = {}) {
  const buffer = toBuffer(zipInput);
  if (!buffer.length) {
    throw new Error('Uploaded file is empty or not a valid ZIP archive.');
  }

  let zip;
  try {
    zip = new AdmZip(buffer);
  } catch (error) {
    throw new Error('Could not read ZIP archive: ' + error.message);
  }

  const entries = zip.getEntries();
  const iflwEntries = entries.filter(e => !e.isDirectory && e.entryName.toLowerCase().endsWith('.iflw'));
  if (!iflwEntries.length) {
    throw new Error('No .iflw files found inside the ZIP archive.');
  }

  const iflows = iflwEntries.map(entry => {
    const xml = entry.getData().toString('utf8');
    return {
      path: entry.entryName,
      name: path.posix.basename(entry.entryName, '.iflw'),
      ...inspectIflw(xml, { includeSvg })
    };
  });

  return {
    fileName: safeName(fileName, 'flow.zip'),
    iflowCount: iflows.length,
    preservedFilesCount: entries.filter(e => !e.isDirectory && !e.entryName.toLowerCase().endsWith('.iflw')).length,
    iflows
  };
}

/**
 * Accepts a .zip (PK header) or a bare .iflw and inspects it.
 * `content` is a Buffer; `fileName` supplies the name shown in the result.
 */
function inspectFlowFile(content, { fileName = '', includeSvg = true } = {}) {
  const buffer = toBuffer(content);
  const isZip = buffer.length >= 2 && buffer[0] === 0x50 && buffer[1] === 0x4b;

  if (isZip) {
    return { kind: 'zip', ...inspectZip(buffer, { fileName, includeSvg }) };
  }

  const name = path.posix.basename(String(fileName || 'flow.iflw'), '.iflw');
  return {
    kind: 'iflw',
    fileName: safeName(fileName, 'flow.iflw'),
    iflowCount: 1,
    preservedFilesCount: 0,
    iflows: [{ path: `${name}.iflw`, name, ...inspectIflw(buffer.toString('utf8'), { includeSvg }) }]
  };
}

module.exports = {
  inspectIflw,
  inspectZip,
  inspectFlowFile
};
