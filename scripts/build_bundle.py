#!/usr/bin/env python3
# ============================================================================
# GENORA DIGITAL — build_bundle.py
# ----------------------------------------------------------------------------
# Menggabungkan seluruh ES Modules di folder js/ menjadi satu file
# js/genora-bundle.js (format module-lite) supaya aplikasi bisa dibuka:
#   - via http(s):// (GitHub Pages / Vercel / localhost), dan
#   - langsung via file:// (klik dua kali index.html).
#
# Sekaligus memperbarui parameter anti-cache `?v=<hash>` pada tag <script>
# di index.html (genora-bundle.js) dan publik.html (publik.js).
#
# Pemakaian (dari root proyek):
#   python3 scripts/build_bundle.py
#
# Perilaku transformasi:
#   1. import { a, b as c } from './x.js'  -> const { a, b: c } = __require('js/x.js');
#   2. import * as ns from './x.js'        -> const ns = __require('js/x.js');
#   3. import { X } from 'https://...'     -> lazy global (window.<lib>.X) dengan
#                                             pesan error ramah bila library gagal termuat.
#   4. import('./x.js')                    -> Promise.resolve(__require('js/x.js'))
#   5. export const/function/async function -> deklarasi biasa + Object.assign(exports, …)
#   6. export { a, b };                    -> a, b masuk daftar ekspor.
# ============================================================================
import hashlib
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENTRY = "js/app.js"
OUT_BUNDLE = ROOT / "js" / "genora-bundle.js"
HTML_FILES = [ROOT / "index.html", ROOT / "publik.html"]

# CDN URL (substring) -> nama global UMD di window
CDN_GLOBALS = {"supabase-js": "supabase"}

HEADER = """/* ===========================================================================
 * GENORA DIGITAL — genora-bundle.js  (BUILD OTOMATIS — jangan edit manual)
 * Dibuat oleh scripts/build_bundle.py. Sumber: folder js/ (ES Modules).
 * Bundle ini membuat aplikasi bisa dibuka langsung via file:// (klik dua
 * kali index.html) maupun lewat server http:// (GitHub Pages / Vercel /
 * localhost). Untuk mengubah kode: edit file di js/ lalu jalankan ulang
 * bundler.
 * =========================================================================== */
(function () {
  'use strict';
  var __defs = Object.create(null);
  var __cache = Object.create(null);
  function __define(id, fn) { __defs[id] = fn; }
  function __require(id) {
    if (id in __cache) return __cache[id];
    if (!(id in __defs)) throw new Error('Module tidak ditemukan: ' + id);
    var module = { exports: {} };
    __cache[id] = module.exports; // set sebelum eksekusi -> aman utk siklus
    __defs[id](module, module.exports, __require);
    return module.exports;
  }
  window.__genoraRequire = __require; // debugging
"""

FOOTER = """
  __require('js/app.js');
})();
"""


def die(msg: str) -> None:
    print(f"build_bundle: ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def norm_id(path: Path) -> str:
    """Path file -> id module relatif root proyek (POSIX)."""
    return path.resolve().relative_to(ROOT).as_posix()


def resolve_import(spec: str, importer_id: str) -> str:
    """Ubah spec import relatif ('./x.js', '../core/y.js') jadi id absolut."""
    if re.match(r"^https?://", spec):
        return spec
    base = Path(importer_id).parent
    target = (ROOT / base / spec).resolve()
    if not target.is_file():
        die(f"import '{spec}' di {importer_id} tidak ditemukan -> {target}")
    return norm_id(target)


def lazy_global_getter(names_raw: str, spec: str) -> str:
    """import { X } from 'https://...' -> akses lazy window.<global>.X."""
    lib_key = next((k for k in CDN_GLOBALS if k in spec), None)
    if not lib_key:
        die(f"import CDN tidak dikenal: {spec}")
    global_name = CDN_GLOBALS[lib_key]
    out = [f"/* dari CDN: {spec} -> window.{global_name} (lazy: CDN dimuat asinkron) */"]
    for name in (n.strip() for n in names_raw.split(",") if n.strip()):
        orig = name.split(" as ")[0].strip()
        local = name.split(" as ")[-1].strip()
        out.append(
            f"let {local} = (...__args) => {{ const __g = (typeof window.{global_name} === 'object' && window.{global_name}) || null; "
            f"if (!__g || typeof __g.{orig} !== 'function') throw new Error('Library {global_name} ({lib_key}) belum termuat - periksa folder vendor/ dan koneksi internet, lalu muat ulang halaman.'); "
            f"return __g.{orig}(...__args);}};"
        )
    return "\n".join(out)


def transform_imports(code: str, importer_id: str) -> str:
    """Ganti seluruh statement import (statis & dinamis) sesuai aturan bundler."""

    # --- import dinamis: import('./x.js') --------------------------------
    def dyn_repl(m):
        rid = resolve_import(m.group(1), importer_id)
        return f"Promise.resolve(__require('{rid}'))"

    code = re.sub(r"import\(\s*'([^']+)'\s*\)", dyn_repl, code)

    # --- import * as ns from '...' ----------------------------------------
    def ns_repl(m):
        alias, spec = m.group(1), m.group(2)
        if re.match(r"^https?://", spec):
            die(f"import * as dari CDN tidak didukung: {importer_id}")
        rid = resolve_import(spec, importer_id)
        return f"const {alias} = __require('{rid}');"

    code = re.sub(
        r"import\s*\*\s*as\s+([A-Za-z_$][\w$]*)\s*from\s*'([^']+)'\s*;?", ns_repl, code
    )

    # --- import { a, b as c } from '...' (boleh multi-baris) ---------------
    def named_repl(m):
        names_raw, spec = m.group(1), m.group(2)
        if re.match(r"^https?://", spec):
            return lazy_global_getter(names_raw, spec)
        rid = resolve_import(spec, importer_id)
        pairs = []
        for part in names_raw.split(","):
            part = part.strip()
            if not part:
                continue
            if " as " in part:
                orig, local = (p.strip() for p in part.split(" as "))
                pairs.append(f"{orig}: {local}")
            else:
                pairs.append(part)
        return f"const {{ {', '.join(pairs)} }} = __require('{rid}');"

    code = re.sub(
        r"import\s*\{([^}]*)\}\s*from\s*'([^']+)'\s*;?", named_repl, code, flags=re.S
    )
    return code


def transform_exports(code: str, importer_id: str):
    """Lepas keyword export, kumpulkan nama ekspor. Return (code, [names])."""
    names = []

    def collect(name):
        if name not in names:
            names.append(name)

    # export const/let/var NAME
    code = re.sub(
        r"export\s+(const|let|var)\s+([A-Za-z_$][\w$]*)",
        lambda m: (collect(m.group(2)), f"{m.group(1)} {m.group(2)}")[1],
        code,
    )

    # export async function NAME / export function NAME
    code = re.sub(
        r"export\s+async\s+function\s+([A-Za-z_$][\w$]*)",
        lambda m: (collect(m.group(1)), f"async function {m.group(1)}")[1],
        code,
    )
    code = re.sub(
        r"export\s+function\s+([A-Za-z_$][\w$]*)",
        lambda m: (collect(m.group(1)), f"function {m.group(1)}")[1],
        code,
    )

    # export { a, b as c };
    def brace_repl(m):
        for part in (p.strip() for p in m.group(1).split(",") if p.strip()):
            collect(part.split(" as ")[-1].strip())
        return ""

    code = re.sub(r"export\s*\{([^}]*)\}\s*;?", brace_repl, code)

    if re.search(r"export\s+default", code):
        die(f"export default tidak didukung bundler: {importer_id}")

    return code, names


def collect_graph(entry_id: str):
    """DFS seluruh modul yang reachable dari entry (import statis + dinamis)."""
    seen, order = set(), []

    def visit(mid):
        if mid in seen:
            return
        seen.add(mid)
        path = ROOT / mid
        if not path.is_file():
            die(f"modul hilang: {mid}")
        code = path.read_text(encoding="utf-8")
        deps = []
        for spec in re.findall(r"from\s+'([^']+)'", code) + re.findall(
            r"import\(\s*'([^']+)'\s*\)", code
        ):
            if re.match(r"^https?://", spec):
                continue
            deps.append(resolve_import(spec, mid))
        order.append(mid)
        for dep in deps:
            visit(dep)

    visit(entry_id)
    return order


def build() -> str:
    order = collect_graph(ENTRY)
    parts = [HEADER]
    for mid in order:
        src = (ROOT / mid).read_text(encoding="utf-8")
        code = transform_imports(src, mid)
        code, names = transform_exports(code, mid)
        exports_js = ", ".join(f"{n}: {n}" for n in names)
        export_block = (
            f"/*__exports__ {mid}*/\n"
            f"Object.assign(exports, {{ {exports_js} }});\n"
        ) if exports_js else ""
        parts.append(
            f"__define('{mid}', function (module, exports, __require) {{\n"
            f"{code}\n"
            f"{export_block}"
            f"}});\n"
        )
    parts.append(FOOTER)
    return "".join(parts)


def update_html_version(bundle_sha: str) -> None:
    """Perbarui ?v= pada tag script bundle & publik.js di kedua HTML."""
    jobs = [(HTML_FILES[0], r"(genora-bundle\.js\?v=)[0-9a-f]+", bundle_sha)]
    publik_sha = hashlib.sha256((ROOT / "js" / "publik.js").read_bytes()).hexdigest()[:8]
    jobs.append((HTML_FILES[1], r"(publik\.js\?v=)[0-9a-f]+", publik_sha))
    for path, pattern, ver in jobs:
        html = path.read_text(encoding="utf-8")
        new = re.sub(pattern, lambda m: m.group(1) + ver, html)
        if new != html:
            path.write_text(new, encoding="utf-8")
            print(f"  {path.name}: ?v= -> {ver}")


def main() -> None:
    print("build_bundle: menggabungkan modul js/ ...")
    bundle = build()
    OUT_BUNDLE.write_text(bundle, encoding="utf-8")
    sha = hashlib.sha256(bundle.encode("utf-8")).hexdigest()[:8]
    print(f"  js/genora-bundle.js ditulis ({len(bundle):,} bytes, sha256[:8]={sha})")
    update_html_version(sha)
    print("build_bundle: selesai.")


if __name__ == "__main__":
    main()
