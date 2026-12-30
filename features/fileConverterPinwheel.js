import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const WHEEL_SIZE = 284;
const INNER_RADIUS = 42;
const OUTER_RADIUS = 122;
const HOVER_OUTER_RADIUS = 132;
const DRAG_POINTER_POLL_MS = 45;

const TONE_POSITIVE = '#81c995';
const TONE_ALERT = '#f28b82';

// File categories & popular target formats shown in the pinwheel
const FORMAT_GROUPS = [
    {
        name: 'Image',
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'tiff', 'tif', 'gif', 'ico', 'avif', 'svg'],
        targets: ['png', 'jpg', 'webp', 'pdf', 'bmp', 'ico'],
    },
    {
        name: 'Document',
        extensions: ['docx', 'doc', 'odt', 'rtf', 'txt', 'md', 'markdown', 'html', 'htm'],
        targets: ['pdf', 'docx', 'odt', 'txt', 'rtf', 'html'],
    },
    {
        name: 'Spreadsheet',
        extensions: ['xlsx', 'xls', 'ods', 'csv', 'tsv'],
        targets: ['xlsx', 'ods', 'csv', 'pdf', 'html', 'json'],
    },
    {
        name: 'Presentation',
        extensions: ['pptx', 'ppt', 'odp'],
        targets: ['pdf', 'pptx', 'odp', 'png'],
    },
    {
        name: 'PDF',
        extensions: ['pdf'],
        targets: ['png', 'jpg', 'txt', 'docx', 'html'],
    },
    {
        name: 'Audio',
        extensions: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'aac', 'opus', 'wma'],
        targets: ['mp3', 'wav', 'flac', 'ogg', 'm4a', 'opus'],
    },
    {
        name: 'Video',
        extensions: ['mp4', 'mkv', 'webm', 'mov', 'avi', 'm4v', 'flv', 'wmv'],
        targets: ['mp4', 'mkv', 'webm', 'mov', 'gif', 'mp3'],
    },
    {
        name: 'Data',
        extensions: ['json', 'yaml', 'yml', 'xml', 'toml'],
        targets: ['json', 'yaml', 'xml', 'csv', 'txt'],
    },
    {
        name: 'Archive',
        extensions: ['zip', 'tar', 'gz', 'tgz', 'xz', '7z'],
        targets: ['zip', 'tar.gz', 'tar', '7z'],
    },
];

function hexToRgb01(hex) {
    const clean = (hex || '#c8cdfa').replace('#', '');
    return [
        (parseInt(clean.slice(0, 2), 16) || 200) / 255,
        (parseInt(clean.slice(2, 4), 16) || 205) / 255,
        (parseInt(clean.slice(4, 6), 16) || 250) / 255,
    ];
}

function getFileExtension(filePath) {
    const base = GLib.path_get_basename(filePath).toLowerCase();
    if (base.endsWith('.tar.gz'))
        return 'tar.gz';
    if (base.endsWith('.tar.xz'))
        return 'tar.xz';
    const dot = base.lastIndexOf('.');
    if (dot <= 0 || dot === base.length - 1)
        return '';
    return base.slice(dot + 1);
}

function getFileStem(filePath) {
    const base = GLib.path_get_basename(filePath);
    const lower = base.toLowerCase();
    if (lower.endsWith('.tar.gz'))
        return base.slice(0, -7);
    if (lower.endsWith('.tar.xz'))
        return base.slice(0, -7);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(0, dot) : base;
}

function getTargetFormatsForFile(filePath) {
    const ext = getFileExtension(filePath);
    if (!ext)
        return null;

    const normalized = ext === 'jpeg' ? 'jpg'
        : ext === 'tif' ? 'tiff'
            : ext === 'htm' ? 'html'
                : ext === 'yml' ? 'yaml'
                    : ext === 'markdown' ? 'md'
                        : ext === 'tgz' ? 'tar.gz'
                            : ext;

    for (const group of FORMAT_GROUPS) {
        if (group.extensions.includes(ext) || group.extensions.includes(normalized)) {
            const targets = group.targets.filter(t => t !== normalized && t !== ext);
            return {
                groupName: group.name,
                sourceExt: ext.toUpperCase(),
                targets: targets.slice(0, 6),
            };
        }
    }

    return null;
}

function parseUriList(rawText) {
    if (!rawText)
        return [];

    const paths = [];
    for (const rawLine of rawText.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#') || line === 'copy' || line === 'cut')
            continue;

        let path = null;
        if (line.startsWith('file://')) {
            try {
                [path] = GLib.filename_from_uri(line);
            } catch {
                path = null;
            }
        } else if (line.startsWith('/')) {
            path = line;
        }

        if (path && GLib.file_test(path, GLib.FileTest.IS_REGULAR))
            paths.push(path);
    }

    return paths;
}

function buildUniqueOutputPath(srcPath, targetExt) {
    const dir = GLib.path_get_dirname(srcPath);
    const stem = getFileStem(srcPath);
    const ext = targetExt.toLowerCase();

    let candidate = GLib.build_filenamev([dir, `${stem}.${ext}`]);
    if (!GLib.file_test(candidate, GLib.FileTest.EXISTS))
        return candidate;

    for (let i = 1; i <= 999; i++) {
        candidate = GLib.build_filenamev([dir, `${stem} (${i}).${ext}`]);
        if (!GLib.file_test(candidate, GLib.FileTest.EXISTS))
            return candidate;
    }

    return GLib.build_filenamev([dir, `${stem}-${Date.now()}.${ext}`]);
}

function buildSingleImagePdfBytes(jpegBytes, width, height) {
    // Standards-compliant single-page PDF embedding a JPEG stream (/DCTDecode) with zero external tools
    const enc = s => new TextEncoder().encode(s);
    const parts = [];
    const offsets = [0];
    let length = 0;

    const push = chunk => {
        parts.push(chunk);
        length += chunk.length;
    };

    const startObj = num => {
        offsets[num] = length;
        push(enc(`${num} 0 obj\n`));
    };

    // Scale page points cleanly (72 pt/in at 96 dpi equivalent, clamped to reasonable bounds)
    const ptW = Math.max(72, Math.round(width * 0.75));
    const ptH = Math.max(72, Math.round(height * 0.75));

    push(enc('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n'));

    startObj(1);
    push(enc('<< /Type /Catalog /Pages 2 0 R >>\nendobj\n'));

    startObj(2);
    push(enc('<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n'));

    startObj(3);
    push(enc(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${ptW} ${ptH}] ` +
        `/Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>\nendobj\n`
    ));

    startObj(4);
    push(enc(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
    ));
    push(jpegBytes);
    push(enc('\nendstream\nendobj\n'));

    const contentStr = `q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q\n`;
    startObj(5);
    push(enc(`<< /Length ${contentStr.length} >>\nstream\n${contentStr}endstream\nendobj\n`));

    const xrefOffset = length;
    push(enc(`xref\n0 6\n0000000000 65535 f \n`));
    for (let i = 1; i <= 5; i++)
        push(enc(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`));

    push(enc(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`));

    const merged = new Uint8Array(length);
    let pos = 0;
    for (const chunk of parts) {
        merged.set(chunk, pos);
        pos += chunk.length;
    }
    return merged;
}

function runSubprocessAsync(argv) {
    return new Promise((resolve, reject) => {
        let proc;
        try {
            proc = Gio.Subprocess.new(
                argv,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
            );
        } catch (e) {
            reject(e);
            return;
        }

        proc.communicate_utf8_async(null, null, (p, res) => {
            try {
                const [, stdout, stderr] = p.communicate_utf8_finish(res);
                if (p.get_successful())
                    resolve(stdout || '');
                else
                    reject(new Error((stderr || stdout || 'Conversion command failed').trim()));
            } catch (e) {
                reject(e);
            }
        });
    });
}

async function convertFile(srcPath, targetExt) {
    const ext = targetExt.toLowerCase();
    const srcExt = getFileExtension(srcPath);
    const outPath = buildUniqueOutputPath(srcPath, ext);
    const outDir = GLib.path_get_dirname(srcPath);

    const magick = GLib.find_program_in_path('magick');
    const convertBin = GLib.find_program_in_path('convert');
    const ffmpeg = GLib.find_program_in_path('ffmpeg');
    const libreoffice =
        GLib.find_program_in_path('libreoffice') ||
        GLib.find_program_in_path('soffice');
    const pandoc = GLib.find_program_in_path('pandoc');
    const pdftoppm = GLib.find_program_in_path('pdftoppm');
    const pdftotext = GLib.find_program_in_path('pdftotext');
    const python3 = GLib.find_program_in_path('python3');
    const tar = GLib.find_program_in_path('tar');
    const zip = GLib.find_program_in_path('zip');
    const unzip = GLib.find_program_in_path('unzip');
    const sevenZip = GLib.find_program_in_path('7z') || GLib.find_program_in_path('7za');

    const groupInfo = getTargetFormatsForFile(srcPath);
    const group = groupInfo?.groupName ?? '';

    // 1. IMAGES
    if (group === 'Image') {
        if (ext === 'pdf') {
            if (magick) {
                await runSubprocessAsync([magick, srcPath, outPath]);
                return outPath;
            }
            if (convertBin) {
                await runSubprocessAsync([convertBin, srcPath, outPath]);
                return outPath;
            }
            // Zero-dependency GdkPixbuf -> PDF conversion
            const pixbuf = GdkPixbuf.Pixbuf.new_from_file(srcPath);
            const [ok, jpegBytes] = pixbuf.save_to_bufferv('jpeg', ['quality'], ['92']);
            if (!ok || !jpegBytes)
                throw new Error('Could not encode image to PDF');
            const pdfBytes = buildSingleImagePdfBytes(
                jpegBytes,
                pixbuf.get_width(),
                pixbuf.get_height()
            );
            Gio.File.new_for_path(outPath).replace_contents(
                pdfBytes, null, false, Gio.FileCreateFlags.NONE, null
            );
            return outPath;
        }

        if (magick) {
            await runSubprocessAsync([magick, srcPath, outPath]);
            return outPath;
        }
        if (convertBin) {
            await runSubprocessAsync([convertBin, srcPath, outPath]);
            return outPath;
        }

        const pixbufFmtMap = {
            png: 'png',
            jpg: 'jpeg',
            jpeg: 'jpeg',
            bmp: 'bmp',
            tiff: 'tiff',
            ico: 'ico',
        };
        if (pixbufFmtMap[ext] && srcExt !== 'webp' && srcExt !== 'avif') {
            const pixbuf = GdkPixbuf.Pixbuf.new_from_file(srcPath);
            const fmt = pixbufFmtMap[ext];
            const keys = fmt === 'jpeg' ? ['quality'] : [];
            const vals = fmt === 'jpeg' ? ['92'] : [];
            pixbuf.savev(outPath, fmt, keys, vals);
            return outPath;
        }

        if (ffmpeg) {
            const args = [ffmpeg, '-y', '-i', srcPath];
            if (ext === 'ico')
                args.push('-vf', 'scale=256:256:force_original_aspect_ratio=decrease');
            args.push(outPath);
            await runSubprocessAsync(args);
            return outPath;
        }

        throw new Error(`Install ImageMagick or ffmpeg to convert to ${ext.toUpperCase()}`);
    }

    // 2. AUDIO & VIDEO
    if (group === 'Audio' || group === 'Video') {
        if (!ffmpeg)
            throw new Error('Install ffmpeg to convert audio/video files');

        const args = [ffmpeg, '-y', '-i', srcPath];
        if (group === 'Video' && ext === 'mp3') {
            args.push('-vn', '-q:a', '2');
        } else if (group === 'Video' && ext === 'gif') {
            args.push(
                '-vf',
                'fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen[p];[s1][p]paletteuse'
            );
        }
        args.push(outPath);
        await runSubprocessAsync(args);
        return outPath;
    }

    // 3. PDF -> PNG / JPG / TXT / DOCX / HTML
    if (group === 'PDF') {
        if ((ext === 'png' || ext === 'jpg') && pdftoppm) {
            const prefix = GLib.build_filenamev([
                outDir,
                `${getFileStem(outPath)}`,
            ]);
            const fmtFlag = ext === 'png' ? '-png' : '-jpeg';
            await runSubprocessAsync([pdftoppm, fmtFlag, '-singlefile', srcPath, prefix]);
            const expected = `${prefix}.${ext}`;
            if (expected !== outPath && GLib.file_test(expected, GLib.FileTest.IS_REGULAR))
                Gio.File.new_for_path(expected).move(Gio.File.new_for_path(outPath), Gio.FileCopyFlags.OVERWRITE, null, null);
            return outPath;
        }
        if ((ext === 'png' || ext === 'jpg') && (magick || convertBin)) {
            await runSubprocessAsync([magick || convertBin, `${srcPath}[0]`, outPath]);
            return outPath;
        }
        if (ext === 'txt' && pdftotext) {
            await runSubprocessAsync([pdftotext, srcPath, outPath]);
            return outPath;
        }
        if (libreoffice) {
            return await runLibreOfficeConvert(libreoffice, srcPath, ext, outPath, {
                infilter: 'writer_pdf_import',
            });
        }
        throw new Error(`Install poppler-utils or LibreOffice to convert PDF → ${ext.toUpperCase()}`);
    }

    // 4. DOCUMENTS / SPREADSHEETS / PRESENTATIONS
    if (group === 'Document' || group === 'Spreadsheet' || group === 'Presentation') {
        if (group === 'Spreadsheet' && ext === 'json' && (srcExt === 'csv' || srcExt === 'tsv') && python3) {
            const py = `
import csv, json, sys
delim = '\\t' if sys.argv[1].lower().endswith('.tsv') else ','
with open(sys.argv[1], 'r', encoding='utf-8', errors='replace', newline='') as f:
    rows = list(csv.DictReader(f, delimiter=delim))
with open(sys.argv[2], 'w', encoding='utf-8') as f:
    json.dump(rows, f, indent=2, ensure_ascii=False)
`;
            await runSubprocessAsync([python3, '-c', py, srcPath, outPath]);
            return outPath;
        }

        if (libreoffice && ['pdf', 'docx', 'odt', 'txt', 'rtf', 'html', 'xlsx', 'ods', 'csv', 'pptx', 'odp', 'png'].includes(ext)) {
            return await runLibreOfficeConvert(libreoffice, srcPath, ext, outPath);
        }

        if (pandoc && ['docx', 'odt', 'rtf', 'txt', 'md', 'html', 'pdf'].includes(ext)) {
            await runSubprocessAsync([pandoc, srcPath, '-o', outPath]);
            return outPath;
        }

        // Built-in python3 fallback for simple text/md/html/docx -> txt/html
        if (python3 && ['txt', 'html'].includes(ext)) {
            const py = `
import html, sys, zipfile, xml.etree.ElementTree as ET
src, dst, ext = sys.argv[1], sys.argv[2], sys.argv[3]
if src.lower().endswith('.docx'):
    with zipfile.ZipFile(src) as z:
        root = ET.fromstring(z.read('word/document.xml'))
    paras = []
    for p in root.iter():
        if p.tag.endswith('}p'):
            txt = ''.join(t.text or '' for t in p.iter() if t.tag.endswith('}t'))
            paras.append(txt)
    content = '\\n'.join(paras)
else:
    with open(src, 'r', encoding='utf-8', errors='replace') as f:
        content = f.read()
if ext == 'html':
    body = '<br>\\n'.join(html.escape(line) for line in content.splitlines())
    out = f'<!DOCTYPE html><html><meta charset="utf-8"><body><p>{body}</p></body></html>\\n'
else:
    out = content
with open(dst, 'w', encoding='utf-8') as f:
    f.write(out)
`;
            await runSubprocessAsync([python3, '-c', py, srcPath, outPath, ext]);
            return outPath;
        }

        throw new Error(`Install LibreOffice to convert ${srcExt.toUpperCase()} → ${ext.toUpperCase()}`);
    }

    // 5. DATA / CONFIG
    if (group === 'Data') {
        if (!python3)
            throw new Error('python3 required for data conversion');

        const py = `
import csv, json, sys, xml.etree.ElementTree as ET
src, dst, src_ext, dst_ext = sys.argv[1], sys.argv[2], sys.argv[3], sys.argv[4]
raw = open(src, 'r', encoding='utf-8', errors='replace').read()
data = None
if src_ext == 'json':
    data = json.loads(raw)
elif src_ext in ('yaml', 'yml'):
    import yaml
    data = yaml.safe_load(raw)
elif src_ext == 'toml':
    import tomllib
    data = tomllib.loads(raw)
elif src_ext == 'xml':
    def elem_to_obj(el):
        children = list(el)
        if not children:
            return (el.text or '').strip()
        res = {}
        for ch in children:
            val = elem_to_obj(ch)
            if ch.tag in res:
                if not isinstance(res[ch.tag], list):
                    res[ch.tag] = [res[ch.tag]]
                res[ch.tag].append(val)
            else:
                res[ch.tag] = val
        return res
    root = ET.fromstring(raw)
    data = {root.tag: elem_to_obj(root)}
else:
    data = raw

if dst_ext == 'json':
    out = json.dumps(data, indent=2, ensure_ascii=False) + '\\n'
elif dst_ext == 'yaml':
    try:
        import yaml
        out = yaml.safe_dump(data, sort_keys=False, allow_unicode=True)
    except ImportError:
        out = json.dumps(data, indent=2, ensure_ascii=False) + '\\n'
elif dst_ext == 'xml':
    def build_xml(tag, obj):
        el = ET.Element(str(tag))
        if isinstance(obj, dict):
            for k, v in obj.items():
                el.append(build_xml(k, v))
        elif isinstance(obj, list):
            for v in obj:
                el.append(build_xml('item', v))
        else:
            el.text = '' if obj is None else str(obj)
        return el
    root = build_xml('root', data)
    ET.indent(root, space='  ')
    out = ET.tostring(root, encoding='unicode') + '\\n'
elif dst_ext == 'csv':
    rows = data if isinstance(data, list) else [data]
    dict_rows = [r if isinstance(r, dict) else {'value': r} for r in rows]
    keys = list(dict.fromkeys(k for r in dict_rows for k in r.keys()))
    with open(dst, 'w', encoding='utf-8', newline='') as f:
        w = csv.DictWriter(f, fieldnames=keys)
        w.writeheader()
        w.writerows(dict_rows)
    sys.exit(0)
else:
    out = json.dumps(data, indent=2, ensure_ascii=False) if not isinstance(data, str) else data
with open(dst, 'w', encoding='utf-8') as f:
    f.write(out)
`;
        await runSubprocessAsync([python3, '-c', py, srcPath, outPath, srcExt, ext]);
        return outPath;
    }

    // 6. ARCHIVES
    if (group === 'Archive') {
        const tmpDir = GLib.dir_make_tmp('slateos-conv-XXXXXX');
        try {
            if (srcExt === 'zip' && unzip) {
                await runSubprocessAsync([unzip, '-q', srcPath, '-d', tmpDir]);
            } else if (['tar', 'gz', 'tgz', 'tar.gz', 'xz', 'tar.xz'].includes(srcExt) && tar) {
                await runSubprocessAsync([tar, '-xf', srcPath, '-C', tmpDir]);
            } else if (sevenZip) {
                await runSubprocessAsync([sevenZip, 'x', '-y', `-o${tmpDir}`, srcPath]);
            } else {
                throw new Error(`No extractor available for .${srcExt}`);
            }

            if (ext === 'zip' && zip) {
                await runSubprocessAsync([
                    'sh', '-c', 'cd "$1" && "$2" -qr "$3" .', '--', tmpDir, zip, outPath,
                ]);
            } else if (ext === 'tar.gz' && tar) {
                await runSubprocessAsync([tar, '-czf', outPath, '-C', tmpDir, '.']);
            } else if (ext === 'tar' && tar) {
                await runSubprocessAsync([tar, '-cf', outPath, '-C', tmpDir, '.']);
            } else if (ext === '7z' && sevenZip) {
                await runSubprocessAsync([
                    'sh', '-c', 'cd "$1" && "$2" a -y "$3" .', '--', tmpDir, sevenZip, outPath,
                ]);
            } else {
                throw new Error(`No archiver available for .${ext}`);
            }
            return outPath;
        } finally {
            try {
                await runSubprocessAsync(['rm', '-rf', tmpDir]);
            } catch {
                // Ignore temp cleanup failure
            }
        }
    }

    throw new Error(`Unsupported conversion: ${srcExt.toUpperCase()} → ${ext.toUpperCase()}`);
}

async function runLibreOfficeConvert(loBin, srcPath, targetExt, desiredOutPath, { infilter = null } = {}) {
    // Isolate user profile so headless conversion works even while LibreOffice GUI is running,
    // and convert into a private temp dir first so we never clobber an existing file.
    const tmpOut = GLib.dir_make_tmp('slateos-lo-out-XXXXXX');
    const profileDir = GLib.build_filenamev([GLib.get_tmp_dir(), 'slateos-lo-profile']);
    const profileUri = GLib.filename_to_uri(profileDir, null);

    try {
        const args = [
            loBin,
            `-env:UserInstallation=${profileUri}`,
            '--headless',
            '--norestore',
        ];
        if (infilter)
            args.push(`--infilter=${infilter}`);
        args.push('--convert-to', targetExt, '--outdir', tmpOut, srcPath);

        await runSubprocessAsync(args);

        const expectedName = `${getFileStem(srcPath)}.${targetExt}`;
        let produced = GLib.build_filenamev([tmpOut, expectedName]);
        if (!GLib.file_test(produced, GLib.FileTest.IS_REGULAR)) {
            // Find whichever file LibreOffice emitted in tmpOut
            const dir = Gio.File.new_for_path(tmpOut);
            const en = dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null);
            let info;
            while ((info = en.next_file(null)) !== null) {
                produced = GLib.build_filenamev([tmpOut, info.get_name()]);
                break;
            }
            en.close(null);
        }

        if (!GLib.file_test(produced, GLib.FileTest.IS_REGULAR))
            throw new Error(`LibreOffice did not produce a .${targetExt} file`);

        Gio.File.new_for_path(produced).move(
            Gio.File.new_for_path(desiredOutPath),
            Gio.FileCopyFlags.OVERWRITE,
            null,
            null
        );
        return desiredOutPath;
    } finally {
        try {
            await runSubprocessAsync(['rm', '-rf', tmpOut]);
        } catch {
            // Ignore cleanup failure
        }
    }
}

export class FileConverterPinwheel {
    constructor({ onNotify }) {
        this._onNotify = onNotify;
        this._accentHex = '#c8cdfa';

        this._isOpen = false;
        this._openedDuringDrag = false;
        this._isDragging = false;
        this._draggedPaths = [];
        this._activeFilePath = null;
        this._sourceExt = '';
        this._targets = [];
        this._hoveredIndex = -1;
        this._hoveringCenter = false;

        this._centerX = 0;
        this._centerY = 0;

        this._dnd = null;
        this._selection = null;
        this._signalConns = [];
        this._stageCaptureId = 0;
        this._pointerPollId = 0;
        this._transferCancellable = null;
        this._sliceLabels = [];

        this._buildUI();
    }

    get isOpen() {
        return this._isOpen;
    }

    setAccentColor(hex) {
        if (hex) {
            this._accentHex = hex;
            if (this._isOpen)
                this._canvas?.queue_repaint();
        }
    }

    _buildUI() {
        this._root = new St.Widget({
            name: 'slateOSConverterPinwheel',
            style_class: 'slateos-converter-root',
            reactive: false,
            visible: false,
        });

        this._wheelContainer = new St.Widget({
            style_class: 'slateos-converter-wheel-wrap',
            reactive: true,
        });

        this._canvas = new St.DrawingArea({
            style_class: 'slateos-converter-canvas',
            reactive: false,
        });
        this._canvas.connect('repaint', area => this._drawWheel(area));
        this._wheelContainer.add_child(this._canvas);

        this._labelsLayer = new St.Widget({
            reactive: false,
        });
        this._wheelContainer.add_child(this._labelsLayer);

        this._centerLabel = new St.Label({
            style_class: 'slateos-converter-center-label',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._wheelContainer.add_child(this._centerLabel);

        this._captionPill = new St.Label({
            style_class: 'slateos-converter-caption',
            x_align: Clutter.ActorAlign.CENTER,
        });
        this._captionPill.clutter_text.set({
            ellipsize: Pango.EllipsizeMode.END,
            line_wrap: false,
            single_line_mode: true,
        });

        this._root.add_child(this._wheelContainer);
        this._root.add_child(this._captionPill);

        Main.uiGroup.add_child(this._root);
    }

    enable() {
        // 1. Track external Wayland/X11 drag-and-drop via Meta.Dnd
        try {
            this._dnd = global.backend?.get_dnd?.() ?? null;
            if (this._dnd) {
                this._connect(this._dnd, 'dnd-enter', () => {
                    this._isDragging = true;
                    this._readSelectionUris(Meta.SelectionType.SELECTION_DND);
                });

                this._connect(this._dnd, 'dnd-position-change', (_dnd, x, y) => {
                    this._isDragging = true;
                    if (this._isOpen)
                        this._updateHoverFromPointer(x, y);
                });

                this._connect(this._dnd, 'dnd-leave', () => {
                    this._isDragging = false;
                    if (this._isOpen && this._openedDuringDrag)
                        this._commitOrCancelDrop();
                    this._draggedPaths = [];
                });
            }
        } catch {
            this._dnd = null;
        }

        // 2. Track Meta.Selection SELECTION_DND owner changes to capture file URI(s)
        try {
            this._selection = global.display?.get_selection?.() ?? null;
            if (this._selection) {
                this._connect(this._selection, 'owner-changed', (_sel, selType, source) => {
                    if (selType !== Meta.SelectionType.SELECTION_DND)
                        return;

                    if (source) {
                        this._isDragging = true;
                        this._readSelectionUris(Meta.SelectionType.SELECTION_DND, source);
                    } else {
                        this._isDragging = false;
                        if (this._isOpen && this._openedDuringDrag)
                            this._commitOrCancelDrop();
                        this._draggedPaths = [];
                    }
                });
            }
        } catch {
            this._selection = null;
        }
    }

    _connect(obj, signal, handler) {
        if (!obj || typeof obj.connect !== 'function')
            return;
        const id = obj.connect(signal, handler);
        this._signalConns.push({ obj, id });
    }

    _readSelectionUris(selectionType, source = null, onDone = null) {
        if (!this._selection) {
            onDone?.([]);
            return;
        }

        let mimetypes = [];
        try {
            mimetypes = source?.get_mimetypes?.() ?? this._selection.get_mimetypes(selectionType) ?? [];
        } catch {
            mimetypes = [];
        }

        const preferredMime = ['text/uri-list', 'x-special/gnome-copied-files']
            .find(m => mimetypes.includes(m));

        if (!preferredMime) {
            onDone?.([]);
            return;
        }

        if (this._transferCancellable)
            this._transferCancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._transferCancellable = cancellable;

        const stream = Gio.MemoryOutputStream.new_resizable();
        try {
            this._selection.transfer_async(
                selectionType,
                preferredMime,
                -1,
                stream,
                cancellable,
                (sel, res) => {
                    if (this._transferCancellable === cancellable)
                        this._transferCancellable = null;

                    let paths = [];
                    try {
                        sel.transfer_finish(res);
                        stream.close(null);
                        const bytes = stream.steal_as_bytes();
                        const data = bytes?.get_data?.();
                        if (data) {
                            const text = new TextDecoder('utf-8').decode(data);
                            paths = parseUriList(text);
                        }
                    } catch {
                        paths = [];
                    }

                    if (selectionType === Meta.SelectionType.SELECTION_DND && paths.length > 0)
                        this._draggedPaths = paths;

                    onDone?.(paths);
                }
            );
        } catch {
            onDone?.([]);
        }
    }

    triggerAtCursor() {
        if (this._isOpen) {
            this.close();
            return;
        }

        const [px, py, mods] = global.get_pointer();
        const button1Held = Boolean(mods & Clutter.ModifierType.BUTTON1_MASK);
        const duringDrag = this._isDragging || button1Held;

        // 1. If we already have dragged file path(s), open immediately at the cursor
        if (duringDrag && this._draggedPaths.length > 0) {
            this._openForFile(this._draggedPaths[0], px, py, true);
            return;
        }

        // 2. Try reading active SELECTION_DND on demand
        this._readSelectionUris(Meta.SelectionType.SELECTION_DND, null, dndPaths => {
            if (dndPaths.length > 0) {
                const [cx, cy] = global.get_pointer();
                this._openForFile(dndPaths[0], cx, cy, true);
                return;
            }

            // 3. Fallback: check clipboard if user copied a file (Ctrl+C) and pressed Super+X
            this._readSelectionUris(Meta.SelectionType.SELECTION_CLIPBOARD, null, clipPaths => {
                if (clipPaths.length > 0) {
                    const [cx, cy] = global.get_pointer();
                    this._openForFile(clipPaths[0], cx, cy, false);
                    return;
                }

                this._onNotify?.({
                    iconName: 'dialog-information-symbolic',
                    text: 'Drag (or copy) a file, then press Super + X',
                    tone: this._accentHex,
                });
            });
        });
    }

    _openForFile(filePath, cursorX, cursorY, duringDrag) {
        const formatInfo = getTargetFormatsForFile(filePath);
        if (!formatInfo || formatInfo.targets.length === 0) {
            const name = GLib.path_get_basename(filePath);
            this._onNotify?.({
                iconName: 'dialog-warning-symbolic',
                text: `No conversion formats for ${name}`,
                tone: TONE_ALERT,
            });
            return;
        }

        this._activeFilePath = filePath;
        this._sourceExt = formatInfo.sourceExt;
        this._targets = formatInfo.targets;
        this._hoveredIndex = -1;
        this._hoveringCenter = true;
        this._openedDuringDrag = duringDrag;
        this._isOpen = true;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const wheelPx = Math.round(WHEEL_SIZE * scaleFactor);
        const monitor = Main.layoutManager.primaryMonitor;
        const margin = Math.round(24 * scaleFactor);
        const captionH = Math.round(36 * scaleFactor);

        let cx = Math.round(cursorX);
        let cy = Math.round(cursorY);
        if (monitor) {
            const halfW = Math.round(wheelPx / 2);
            cx = Math.max(monitor.x + halfW + margin, Math.min(cx, monitor.x + monitor.width - halfW - margin));
            cy = Math.max(monitor.y + halfW + margin, Math.min(cy, monitor.y + monitor.height - halfW - captionH - margin));
        }

        this._centerX = cx;
        this._centerY = cy;

        this._wheelContainer.set_size(wheelPx, wheelPx);
        this._wheelContainer.set_position(cx - Math.round(wheelPx / 2), cy - Math.round(wheelPx / 2));
        this._canvas.set_size(wheelPx, wheelPx);
        this._labelsLayer.set_size(wheelPx, wheelPx);

        this._root.show();
        Main.uiGroup.set_child_above_sibling(this._root, null);

        this._rebuildSliceLabels(wheelPx, scaleFactor);
        this._centerLabel.text = this._sourceExt;
        this._layoutCenterLabel(wheelPx);
        this._updateCaption();

        this._wheelContainer.set_pivot_point(0.5, 0.5);
        this._wheelContainer.remove_all_transitions();
        this._wheelContainer.opacity = 0;
        this._wheelContainer.scale_x = 0.72;
        this._wheelContainer.scale_y = 0.72;
        this._wheelContainer.ease({
            opacity: 255,
            scale_x: 1.0,
            scale_y: 1.0,
            duration: 160,
            mode: Clutter.AnimationMode.EASE_OUT_BACK,
        });

        this._canvas.queue_repaint();
        this._startInteractionTracking();
    }

    _rebuildSliceLabels(wheelPx, scaleFactor) {
        this._labelsLayer.destroy_all_children();
        this._sliceLabels = [];

        const count = this._targets.length;
        const sliceAngle = (Math.PI * 2) / count;
        const startOffset = -Math.PI / 2 - sliceAngle / 2;
        const labelR = ((INNER_RADIUS + OUTER_RADIUS) / 2) * scaleFactor;
        const mid = wheelPx / 2;

        for (let i = 0; i < count; i++) {
            const midAngle = startOffset + (i + 0.5) * sliceAngle;
            const lbl = new St.Label({
                style_class: 'slateos-converter-slice-label',
                text: this._targets[i].toUpperCase(),
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
            });
            this._labelsLayer.add_child(lbl);

            const [, natW] = lbl.get_preferred_width(-1);
            const [, natH] = lbl.get_preferred_height(natW);
            const lx = Math.round(mid + labelR * Math.cos(midAngle) - natW / 2);
            const ly = Math.round(mid + labelR * Math.sin(midAngle) - natH / 2);
            lbl.set_position(lx, ly);

            this._sliceLabels.push(lbl);
        }
    }

    _layoutCenterLabel(wheelPx) {
        const [, natW] = this._centerLabel.get_preferred_width(-1);
        const [, natH] = this._centerLabel.get_preferred_height(natW);
        this._centerLabel.set_position(
            Math.round((wheelPx - natW) / 2),
            Math.round((wheelPx - natH) / 2)
        );
    }

    _updateCaption() {
        if (!this._activeFilePath)
            return;

        const base = GLib.path_get_basename(this._activeFilePath);
        if (this._hoveredIndex >= 0 && this._targets[this._hoveredIndex]) {
            const target = this._targets[this._hoveredIndex].toUpperCase();
            this._captionPill.text = this._openedDuringDrag
                ? `${base}  →  Drop to convert to ${target}`
                : `${base}  →  Click to convert to ${target}`;
        } else if (this._hoveringCenter) {
            this._captionPill.text = this._openedDuringDrag
                ? `${base}  ·  Drag onto a format`
                : `${base}  ·  Click a format`;
        } else {
            this._captionPill.text = 'Release outside to cancel';
        }

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const wheelPx = Math.round(WHEEL_SIZE * scaleFactor);
        const [, capW] = this._captionPill.get_preferred_width(-1);
        const capX = Math.round(this._centerX - capW / 2);
        const capY = Math.round(this._centerY + wheelPx / 2 + 8 * scaleFactor);
        this._captionPill.set_position(capX, capY);
    }

    _drawWheel(area) {
        const cr = area.get_context();
        const [w, h] = area.get_surface_size();
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;

        const cx = w / 2;
        const cy = h / 2;
        const innerR = INNER_RADIUS * scaleFactor;
        const outerR = OUTER_RADIUS * scaleFactor;
        const hoverOuterR = HOVER_OUTER_RADIUS * scaleFactor;
        const count = this._targets.length;

        if (count === 0) {
            cr.$dispose();
            return;
        }

        const sliceAngle = (Math.PI * 2) / count;
        const startOffset = -Math.PI / 2 - sliceAngle / 2;
        const angleGap = 0.032;
        const [ar, ag, ab] = hexToRgb01(this._accentHex);
        const isLight = Main.uiGroup?.has_style_class_name('slateos-light-theme') ?? false;

        // Soft outer backdrop ring
        cr.save();
        cr.arc(cx, cy, outerR + 6 * scaleFactor, 0, Math.PI * 2);
        if (isLight)
            cr.setSourceRGBA(0.968, 0.968, 0.968, 0.90);
        else
            cr.setSourceRGBA(0.08, 0.08, 0.10, 0.90);
        cr.fill();
        cr.restore();

        // Draw radial format slices
        for (let i = 0; i < count; i++) {
            const isHovered = i === this._hoveredIndex;
            const a0 = startOffset + i * sliceAngle + angleGap / 2;
            const a1 = startOffset + (i + 1) * sliceAngle - angleGap / 2;
            const rOut = isHovered ? hoverOuterR : outerR;
            const rIn = innerR + 3 * scaleFactor;

            cr.save();
            cr.newPath();
            cr.arc(cx, cy, rOut, a0, a1);
            cr.arcNegative(cx, cy, rIn, a1, a0);
            cr.closePath();

            if (isHovered)
                cr.setSourceRGBA(ar, ag, ab, 0.96);
            else if (isLight)
                cr.setSourceRGBA(0.922, 0.922, 0.937, 0.96);
            else
                cr.setSourceRGBA(0.145, 0.145, 0.17, 0.96);
            cr.fillPreserve();

            if (isHovered)
                cr.setSourceRGBA(1, 1, 1, 0.35);
            else if (isLight)
                cr.setSourceRGBA(0, 0, 0, 0.10);
            else
                cr.setSourceRGBA(1, 1, 1, 0.09);
            cr.setLineWidth(1.2 * scaleFactor);
            cr.stroke();
            cr.restore();
        }

        // Center hub
        cr.save();
        cr.arc(cx, cy, innerR - 2 * scaleFactor, 0, Math.PI * 2);
        if (isLight) {
            if (this._hoveringCenter)
                cr.setSourceRGBA(0.93, 0.93, 0.95, 0.98);
            else
                cr.setSourceRGBA(1.0, 1.0, 1.0, 0.98);
        } else if (this._hoveringCenter) {
            cr.setSourceRGBA(0.14, 0.14, 0.17, 0.98);
        } else {
            cr.setSourceRGBA(0.09, 0.09, 0.11, 0.98);
        }
        cr.fillPreserve();
        cr.setSourceRGBA(isLight ? 0 : 1, isLight ? 0 : 1, isLight ? 0 : 1, isLight ? 0.12 : 0.14);
        cr.setLineWidth(1.2 * scaleFactor);
        cr.stroke();
        cr.restore();

        cr.$dispose();
    }

    _updateHoverFromPointer(px, py) {
        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        const dx = px - this._centerX;
        const dy = py - this._centerY;
        const dist = Math.hypot(dx, dy);

        const innerR = INNER_RADIUS * scaleFactor;
        const maxActiveR = (HOVER_OUTER_RADIUS + 48) * scaleFactor;

        let nextHovered = -1;
        let nextCenter = false;

        if (dist < innerR) {
            nextCenter = true;
        } else if (dist <= maxActiveR && this._targets.length > 0) {
            const count = this._targets.length;
            const sliceAngle = (Math.PI * 2) / count;
            const startOffset = -Math.PI / 2 - sliceAngle / 2;
            let rel = Math.atan2(dy, dx) - startOffset;
            rel = ((rel % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
            nextHovered = Math.min(count - 1, Math.floor(rel / sliceAngle));
        }

        if (nextHovered !== this._hoveredIndex || nextCenter !== this._hoveringCenter) {
            this._hoveredIndex = nextHovered;
            this._hoveringCenter = nextCenter;

            for (let i = 0; i < this._sliceLabels.length; i++) {
                if (i === this._hoveredIndex)
                    this._sliceLabels[i].add_style_class_name('hovered');
                else
                    this._sliceLabels[i].remove_style_class_name('hovered');
            }

            this._centerLabel.text = this._hoveringCenter && this._hoveredIndex < 0
                ? this._sourceExt
                : this._sourceExt;

            this._updateCaption();
            this._canvas.queue_repaint();
        }
    }

    _startInteractionTracking() {
        this._stopInteractionTracking();

        // Only poll pointer during active Wayland DND drag (when Wayland grabs pointer
        // motion away from Shell actors). Non-drag mode uses event-driven MOTION events below.
        if (this._openedDuringDrag) {
            this._pointerPollId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, DRAG_POINTER_POLL_MS, () => {
                if (!this._isOpen) {
                    this._pointerPollId = 0;
                    return GLib.SOURCE_REMOVE;
                }

                const [px, py, mods] = global.get_pointer();
                this._updateHoverFromPointer(px, py);

                const button1Held = Boolean(mods & Clutter.ModifierType.BUTTON1_MASK);
                if (!button1Held) {
                    this._commitOrCancelDrop();
                    return GLib.SOURCE_REMOVE;
                }

                return GLib.SOURCE_CONTINUE;
            });
        }

        // Capture Escape (cancel), motion hover, and clicks in non-drag (clipboard) mode
        this._stageCaptureId = global.stage.connect('captured-event', (_stage, event) => {
            if (!this._isOpen)
                return Clutter.EVENT_PROPAGATE;

            const type = event.type();
            if (type === Clutter.EventType.KEY_PRESS) {
                if (event.get_key_symbol() === Clutter.KEY_Escape) {
                    this.close();
                    return Clutter.EVENT_STOP;
                }
            } else if (!this._openedDuringDrag && type === Clutter.EventType.MOTION) {
                const [px, py] = event.get_coords();
                this._updateHoverFromPointer(px, py);
            } else if (!this._openedDuringDrag && type === Clutter.EventType.BUTTON_PRESS) {
                const [px, py] = event.get_coords();
                this._updateHoverFromPointer(px, py);
                if (event.get_button() === 1 && this._hoveredIndex >= 0)
                    this._commitOrCancelDrop();
                else
                    this.close();
                return Clutter.EVENT_STOP;
            }

            return Clutter.EVENT_PROPAGATE;
        });
    }

    _stopInteractionTracking() {
        if (this._pointerPollId) {
            GLib.Source.remove(this._pointerPollId);
            this._pointerPollId = 0;
        }
        if (this._stageCaptureId) {
            try {
                global.stage.disconnect(this._stageCaptureId);
            } catch {
                // Stage already disposed
            }
            this._stageCaptureId = 0;
        }
    }

    _commitOrCancelDrop() {
        const srcPath = this._activeFilePath;
        const targetExt = this._hoveredIndex >= 0 ? this._targets[this._hoveredIndex] : null;
        this.close();

        if (!srcPath || !targetExt)
            return;

        const baseName = GLib.path_get_basename(srcPath);
        this._onNotify?.({
            iconName: 'document-save-as-symbolic',
            text: `Converting ${baseName} → ${targetExt.toUpperCase()}…`,
            tone: this._accentHex,
            durationMs: 4000,
        });

        convertFile(srcPath, targetExt)
            .then(outPath => {
                const savedName = GLib.path_get_basename(outPath);
                this._onNotify?.({
                    iconName: 'emblem-ok-symbolic',
                    text: `Saved ${savedName}`,
                    tone: TONE_POSITIVE,
                    durationMs: 3200,
                });
            })
            .catch(err => {
                console.error(`[SlateOS] File conversion failed: ${err.message}`);
                const shortMsg = (err.message || 'Conversion failed').split('\n')[0];
                this._onNotify?.({
                    iconName: 'dialog-error-symbolic',
                    text: shortMsg.length > 48 ? `${shortMsg.slice(0, 47)}…` : shortMsg,
                    tone: TONE_ALERT,
                    durationMs: 4000,
                });
            });
    }

    close() {
        this._stopInteractionTracking();
        this._isOpen = false;
        this._openedDuringDrag = false;
        this._hoveredIndex = -1;
        this._hoveringCenter = false;
        this._activeFilePath = null;
        this._targets = [];

        if (this._root)
            this._root.hide();
    }

    disable() {
        this.close();

        if (this._transferCancellable) {
            this._transferCancellable.cancel();
            this._transferCancellable = null;
        }

        for (const { obj, id } of this._signalConns) {
            try {
                obj.disconnect(id);
            } catch {
                // Already disconnected
            }
        }
        this._signalConns = [];
        this._dnd = null;
        this._selection = null;
        this._draggedPaths = [];
        this._sliceLabels = [];

        if (this._root) {
            this._root.destroy();
            this._root = null;
            this._wheelContainer = null;
            this._canvas = null;
            this._labelsLayer = null;
            this._centerLabel = null;
            this._captionPill = null;
        }

        this._onNotify = null;
    }
}
