// ---- Corregir texto: el motor ----
// Lee los operadores de texto de una página, los agrupa en líneas y reescribe
// solo los de la línea corregida. Las letras antiguas salen del contenido (no se
// tapan) y cada operador reescrito termina donde terminaba el original, así que
// lo que viene detrás no se mueve. Sin interfaz: lo usan pdf-correct.js y las
// pruebas. `lib` es siempre pdf-lib.

export class CorreccionError extends Error {
  constructor(codigo, mensaje) {
    super(mensaje);
    this.name = "CorreccionError";
    this.codigo = codigo;
  }
}

export const ESCALA_MINIMA = 0.8;
const MAX_CONTENIDO = 24 * 1024 * 1024;
const MAX_ANIDADO = 8;

// ---------------------------------------------------------------------------
// Letras: nombres de glifo, codificaciones y ToUnicode
// ---------------------------------------------------------------------------
const latin1 = (bytes) => {
  let texto = "";
  for (let i = 0; i < bytes.length; i += 8192) texto += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
  return texto;
};
const aBytes = (texto) => Uint8Array.from(texto, (c) => c.charCodeAt(0) & 255);

const ACENTOS = { acute: "́", grave: "̀", circumflex: "̂", dieresis: "̈", tilde: "̃", caron: "̌", cedilla: "̧", ring: "̊", macron: "̄", breve: "̆", ogonek: "̨", dotaccent: "̇", hungarumlaut: "̋", commaaccent: "̦" };
const NOMBRES = {};
for (const par of (
  "space:  |exclam:!|quotedbl:\"|numbersign:#|dollar:$|percent:%|ampersand:&|quotesingle:'|parenleft:(|parenright:)|asterisk:*|plus:+|comma:,|hyphen:-|period:.|slash:/|" +
  "zero:0|one:1|two:2|three:3|four:4|five:5|six:6|seven:7|eight:8|nine:9|colon::|semicolon:;|less:<|equal:=|greater:>|question:?|at:@|bracketleft:[|backslash:\\|bracketright:]|" +
  "asciicircum:^|underscore:_|grave:`|braceleft:{|braceright:}|asciitilde:~|exclamdown:¡|cent:¢|sterling:£|currency:¤|yen:¥|brokenbar:¦|section:§|dieresis:¨|copyright:©|" +
  "ordfeminine:ª|guillemotleft:«|logicalnot:¬|registered:®|macron:¯|degree:°|plusminus:±|twosuperior:²|threesuperior:³|acute:´|mu:µ|paragraph:¶|periodcentered:·|cedilla:¸|" +
  "onesuperior:¹|ordmasculine:º|guillemotright:»|onequarter:¼|onehalf:½|threequarters:¾|questiondown:¿|AE:Æ|Eth:Ð|multiply:×|Oslash:Ø|Thorn:Þ|germandbls:ß|ae:æ|eth:ð|divide:÷|" +
  "oslash:ø|thorn:þ|dotlessi:ı|dotlessj:ȷ|Lslash:Ł|lslash:ł|OE:Œ|oe:œ|florin:ƒ|circumflex:ˆ|caron:ˇ|breve:˘|dotaccent:˙|ring:˚|ogonek:˛|tilde:˜|hungarumlaut:˝|endash:–|emdash:—|" +
  "quoteleft:‘|quoteright:’|quotesinglbase:‚|quotedblleft:“|quotedblright:”|quotedblbase:„|dagger:†|daggerdbl:‡|bullet:•|ellipsis:…|perthousand:‰|guilsinglleft:‹|guilsinglright:›|" +
  "fraction:⁄|Euro:€|trademark:™|minus:−|ff:ff|fi:fi|fl:fl|ffi:ffi|ffl:ffl|nbspace: |sfthyphen:­|numero:№|" +
  "alpha:α|beta:β|gamma:γ|delta:δ|epsilon:ε|zeta:ζ|eta:η|theta:θ|iota:ι|kappa:κ|lambda:λ|nu:ν|xi:ξ|omicron:ο|pi:π|rho:ρ|sigma:σ|tau:τ|upsilon:υ|phi:φ|chi:χ|psi:ψ|omega:ω|" +
  "Gamma:Γ|Delta:Δ|Theta:Θ|Lambda:Λ|Xi:Ξ|Pi:Π|Sigma:Σ|Upsilon:Υ|Phi:Φ|Psi:Ψ|Omega:Ω|infinity:∞|lessequal:≤|greaterequal:≥|notequal:≠|approxequal:≈|summation:∑|product:∏|radical:√|partialdiff:∂|integral:∫"
).split("|")) {
  const corte = par.indexOf(":");
  NOMBRES[par.slice(0, corte)] = par.slice(corte + 1).replace(/^ {2}$/, " ");
}
const NOMBRE_DE = new Map(Object.entries(NOMBRES).map(([nombre, letra]) => [letra, nombre]));

export function letraDeNombre(nombre) {
  if (!nombre || nombre === ".notdef") return null;
  if (Object.hasOwn(NOMBRES, nombre)) return NOMBRES[nombre];
  if (/^[A-Za-z]$/.test(nombre)) return nombre;
  let m = /^([A-Za-z])([a-z]+)$/.exec(nombre);
  if (m && Object.hasOwn(ACENTOS, m[2])) return (m[1] + ACENTOS[m[2]]).normalize("NFC");
  m = /^uni([0-9A-F]{4})(?:\.|$)/.exec(nombre) || /^u([0-9A-F]{4,6})(?:\.|$)/.exec(nombre);
  if (m && parseInt(m[1], 16) <= 0x10ffff) return String.fromCodePoint(parseInt(m[1], 16));
  if (nombre.includes("_")) {
    const partes = nombre.split("_").map(letraDeNombre);
    return partes.every(Boolean) ? partes.join("") : null;
  }
  return null;
}
function nombreDeLetra(letra) {
  if (NOMBRE_DE.has(letra)) return NOMBRE_DE.get(letra);
  if (/^[A-Za-z]$/.test(letra)) return letra;
  const partes = letra.normalize("NFD");
  if (partes.length === 2) for (const [nombre, marca] of Object.entries(ACENTOS)) if (partes[1] === marca) return partes[0] + nombre;
  return null;
}

const CP1252 = "€\0‚ƒ„…†‡ˆ‰Š‹Œ\0Ž\0\0‘’“”•–—˜™š›œ\0žŸ";
const MAC = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\0ÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";
const ESTANDAR = { 0x27: "’", 0x60: "‘", 0xa1: "¡", 0xa2: "¢", 0xa3: "£", 0xa4: "⁄", 0xa5: "¥", 0xa6: "ƒ", 0xa7: "§", 0xa8: "¤", 0xa9: "'", 0xaa: "“", 0xab: "«", 0xac: "‹", 0xad: "›", 0xae: "ﬁ", 0xaf: "ﬂ", 0xb1: "–", 0xb2: "†", 0xb3: "‡", 0xb4: "·", 0xb6: "¶", 0xb7: "•", 0xb8: "‚", 0xb9: "„", 0xba: "”", 0xbb: "»", 0xbc: "…", 0xbd: "‰", 0xbf: "¿", 0xc1: "`", 0xc2: "´", 0xc3: "ˆ", 0xc4: "˜", 0xc5: "¯", 0xc6: "˘", 0xc7: "˙", 0xc8: "¨", 0xca: "˚", 0xcb: "¸", 0xcd: "˝", 0xce: "˛", 0xcf: "ˇ", 0xd0: "—", 0xe1: "Æ", 0xe3: "ª", 0xe8: "Ł", 0xe9: "Ø", 0xea: "Œ", 0xeb: "º", 0xf1: "æ", 0xf5: "ı", 0xf8: "ł", 0xf9: "ø", 0xfa: "œ", 0xfb: "ß" };
function letraEnBase(base, codigo) {
  if (codigo < 32) return null;
  let letra = null;
  if (base === "WinAnsiEncoding") letra = codigo >= 0x80 && codigo < 0xa0 ? CP1252[codigo - 0x80] : codigo === 127 ? null : String.fromCharCode(codigo);
  else if (base === "MacRomanEncoding") letra = codigo < 127 ? String.fromCharCode(codigo) : codigo > 127 ? MAC[codigo - 128] : null;
  else if (base === "StandardEncoding") letra = ESTANDAR[codigo] || (codigo < 127 ? String.fromCharCode(codigo) : null);
  return letra === "\0" ? null : letra;
}
export function codigoWinAnsi(letra) {
  const cp = letra.codePointAt(0);
  if ((cp >= 32 && cp < 127) || (cp >= 0xa0 && cp <= 0xff)) return cp;
  const i = CP1252.indexOf(letra);
  return i >= 0 && letra !== "\0" ? 0x80 + i : null;
}

// Lo que se enseña y se compara: ligaduras deshechas y espacios normales.
function limpiarLetra(texto) {
  if (!texto) return null;
  const limpio = texto
    .replace(/[ﬀ-ﬆ]/g, (c) => c.normalize("NFKD"))
    .replace(/[  -  　\t]/g, " ")
    .replace(/[­‐‑]/g, "-")
    .replace(/[​-‏﻿]/g, "")
    .normalize("NFC");
  // Zona privada, nulos o «no sé qué es»: la fuente no dice qué letra es.
  // eslint-disable-next-line no-control-regex
  if (!limpio || /[\u0000-\u001f\u007f-\u009f-�]/.test(limpio)) return null;
  return limpio;
}

export function leerToUnicode(texto) {
  const mapa = new Map();
  const aTexto = (hex) => {
    let salida = "";
    for (let i = 0; i + 3 < hex.length; i += 4) salida += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    if (hex.length === 2) salida = String.fromCharCode(parseInt(hex, 16));
    return salida;
  };
  const sinHuecos = (hex) => hex.replace(/\s+/g, "");
  for (const [, bloque] of texto.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const [, de, a] of bloque.matchAll(/<([\s0-9A-Fa-f]*)>\s*<([\s0-9A-Fa-f]*)>/g)) mapa.set(parseInt(sinHuecos(de), 16), aTexto(sinHuecos(a)));
  }
  for (const [, bloque] of texto.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const [, de, hasta, a, lista] of bloque.matchAll(/<([\s0-9A-Fa-f]*)>\s*<([\s0-9A-Fa-f]*)>\s*(?:<([\s0-9A-Fa-f]*)>|\[([\s\S]*?)\])/g)) {
      const inicio = parseInt(sinHuecos(de), 16);
      const fin = Math.min(parseInt(sinHuecos(hasta), 16), inicio + 0xffff);
      if (lista !== undefined) {
        [...lista.matchAll(/<([\s0-9A-Fa-f]*)>/g)].forEach(([, valor], i) => inicio + i <= fin && mapa.set(inicio + i, aTexto(sinHuecos(valor))));
      } else {
        const base = aTexto(sinHuecos(a));
        if (!base) continue;
        const cuerpo = base.slice(0, -1);
        const ultimo = base.charCodeAt(base.length - 1);
        for (let codigo = inicio; codigo <= fin; codigo++) mapa.set(codigo, cuerpo + String.fromCharCode(ultimo + codigo - inicio));
      }
    }
  }
  return mapa;
}

// ---------------------------------------------------------------------------
// Fuentes incrustadas: ¿trae de verdad el dibujo de una letra?
// ---------------------------------------------------------------------------
class Lector {
  constructor(bytes) {
    this.b = bytes;
    this.v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  u8(p) { return this.v.getUint8(p); }
  u16(p) { return this.v.getUint16(p); }
  i16(p) { return this.v.getInt16(p); }
  u32(p) { return this.v.getUint32(p); }
}

function leerSfnt(bytes) {
  const r = new Lector(bytes);
  const tablas = {};
  const n = r.u16(4);
  for (let i = 0; i < n; i++) {
    const p = 12 + i * 16;
    tablas[latin1(bytes.subarray(p, p + 4))] = { ini: r.u32(p + 8), largo: r.u32(p + 12) };
  }
  const cmaps = [];
  if (tablas.cmap) {
    const base = tablas.cmap.ini;
    for (let i = 0; i < r.u16(base + 2); i++) {
      const p = base + 4 + i * 8;
      cmaps.push({ plataforma: r.u16(p), codificacion: r.u16(p + 2), ini: base + r.u32(p + 4) });
    }
  }
  const buscar = (cmap, c) => {
    const p = cmap.ini;
    const formato = r.u16(p);
    if (formato === 0) return c < 256 ? r.u8(p + 6 + c) : 0;
    if (formato === 6) {
      const primero = r.u16(p + 6);
      return c >= primero && c < primero + r.u16(p + 8) ? r.u16(p + 10 + (c - primero) * 2) : 0;
    }
    if (formato === 4) {
      const segmentos = r.u16(p + 6) / 2;
      for (let i = 0; i < segmentos; i++) {
        if (c > r.u16(p + 14 + i * 2)) continue;
        const inicio = r.u16(p + 16 + (segmentos + i) * 2);
        if (c < inicio) return 0;
        const delta = r.u16(p + 16 + (segmentos * 2 + i) * 2);
        const celda = p + 16 + (segmentos * 3 + i) * 2;
        const salto = r.u16(celda);
        if (!salto) return (c + delta) & 0xffff;
        const gid = r.u16(celda + salto + (c - inicio) * 2);
        return gid ? (gid + delta) & 0xffff : 0;
      }
      return 0;
    }
    if (formato === 12) {
      for (let i = 0; i < r.u32(p + 12); i++) {
        const g = p + 16 + i * 12;
        if (c >= r.u32(g) && c <= r.u32(g + 4)) return r.u32(g + 8) + c - r.u32(g);
      }
    }
    return 0;
  };
  const cmap = (plataforma, codificacion) => cmaps.find((c) => c.plataforma === plataforma && c.codificacion === codificacion);
  if (tablas["CFF "]) return { cmap, buscar, cff: leerCff(bytes.subarray(tablas["CFF "].ini, tablas["CFF "].ini + tablas["CFF "].largo)) };
  const largo = r.i16(tablas.head.ini + 50);
  const total = r.u16(tablas.maxp.ini + 4);
  const donde = (gid) => (largo ? r.u32(tablas.loca.ini + gid * 4) : r.u16(tablas.loca.ini + gid * 2) * 2);
  return { cmap, buscar, dibujado: (gid) => gid > 0 && gid < total && donde(gid + 1) > donde(gid) };
}

function leerCff(bytes) {
  const r = new Lector(bytes);
  const indice = (p) => {
    const n = r.u16(p);
    if (!n) return { fin: p + 2, items: [] };
    const tam = r.u8(p + 2);
    const salto = (i) => {
      let v = 0;
      for (let k = 0; k < tam; k++) v = v * 256 + r.u8(p + 3 + i * tam + k);
      return v;
    };
    const base = p + 2 + (n + 1) * tam;
    const items = [];
    for (let i = 0; i < n; i++) items.push([base + salto(i), base + salto(i + 1)]);
    return { fin: base + salto(n), items };
  };
  const diccionario = ([ini, fin]) => {
    const salida = new Map();
    let pila = [];
    for (let p = ini; p < fin; ) {
      const b = r.u8(p++);
      if (b <= 21) {
        salida.set(b === 12 ? 1200 + r.u8(p++) : b, pila);
        pila = [];
      } else if (b === 28) (pila.push(r.i16(p)), (p += 2));
      else if (b === 29) (pila.push(r.v.getInt32(p)), (p += 4));
      else if (b === 30) {
        while (p < fin && (r.u8(p) & 15) !== 15 && r.u8(p) >> 4 !== 15) p++;
        p++;
        pila.push(0);
      } else if (b >= 32 && b <= 246) pila.push(b - 139);
      else if (b >= 247 && b <= 250) pila.push((b - 247) * 256 + r.u8(p++) + 108);
      else if (b >= 251 && b <= 254) pila.push(-(b - 251) * 256 - r.u8(p++) - 108);
    }
    return salida;
  };
  const nombres = indice(r.u8(2));
  const dicts = indice(nombres.fin);
  const cadenas = indice(dicts.fin);
  const top = diccionario(dicts.items[0]);
  const trazos = indice(top.get(17)[0]).items;
  const esCid = top.has(1230);
  const charset = [0];
  const pos = top.get(15)?.[0] ?? 0;
  if (pos > 2) {
    let p = pos;
    const formato = r.u8(p++);
    while (charset.length < trazos.length) {
      const sid = r.u16(p);
      p += 2;
      let cuantos = 0;
      if (formato === 1) cuantos = r.u8(p++);
      else if (formato === 2) (cuantos = r.u16(p)), (p += 2);
      for (let i = 0; i <= cuantos; i++) charset.push(sid + i);
    }
  } else for (let i = 1; i < trazos.length; i++) charset.push(i);
  // Con «endchar» y un ancho caben 4 bytes: menos que eso es una letra vacía.
  const dibujado = (gid) => gid > 0 && gid < trazos.length && trazos[gid][1] - trazos[gid][0] > 4;
  const porCid = new Map(charset.map((sid, gid) => [sid, gid]));
  let porNombre = null;
  const gidDeNombre = (nombre) => {
    if (!porNombre) {
      porNombre = new Map();
      charset.forEach((sid, gid) => {
        if (!gid) return;
        const propio = sid >= 391 && cadenas.items[sid - 391];
        porNombre.set(propio ? latin1(bytes.subarray(...propio)) : SID[sid] || `sid${sid}`, gid);
      });
    }
    return porNombre.get(nombre) || 0;
  };
  return { esCid, dibujado, gidDeCid: (cid) => (esCid ? porCid.get(cid) || 0 : cid), gidDeNombre };
}
// Nombres estándar de CFF (hasta el 228, los del alfabeto latino).
const SID = (".notdef space exclam quotedbl numbersign dollar percent ampersand quoteright parenleft parenright asterisk plus comma hyphen period slash zero one two three four five six seven eight nine colon semicolon less equal greater question at " +
  "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore quoteleft a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde " +
  "exclamdown cent sterling fraction yen florin section currency quotesingle quotedblleft guillemotleft guilsinglleft guilsinglright fi fl endash dagger daggerdbl periodcentered paragraph bullet quotesinglbase quotedblbase quotedblright guillemotright ellipsis perthousand questiondown " +
  "grave acute circumflex tilde macron breve dotaccent dieresis ring cedilla hungarumlaut ogonek caron emdash AE ordfeminine Lslash Oslash OE ordmasculine ae dotlessi lslash oslash oe germandbls " +
  "onesuperior logicalnot mu trademark Eth onehalf plusminus Thorn onequarter divide brokenbar degree thorn threequarters twosuperior registered minus eth multiply threesuperior copyright " +
  "Aacute Acircumflex Adieresis Agrave Aring Atilde Ccedilla Eacute Ecircumflex Edieresis Egrave Iacute Icircumflex Idieresis Igrave Ntilde Oacute Ocircumflex Odieresis Ograve Otilde Scaron Uacute Ucircumflex Udieresis Ugrave Yacute Ydieresis Zcaron " +
  "aacute acircumflex adieresis agrave aring atilde ccedilla eacute ecircumflex edieresis egrave iacute icircumflex idieresis igrave ntilde oacute ocircumflex odieresis ograve otilde scaron uacute ucircumflex udieresis ugrave yacute ydieresis zcaron").split(" ");
NOMBRES.bar = "|";
NOMBRE_DE.set("|", "bar");

function leerType1(bytes) {
  if (bytes[0] === 0x80) {
    // Formato PFB: trozos con cabecera de 6 bytes.
    const partes = [];
    for (let p = 0; p + 6 <= bytes.length && bytes[p] === 0x80 && bytes[p + 1] !== 3; ) {
      const largo = bytes[p + 2] | (bytes[p + 3] << 8) | (bytes[p + 4] << 16) | (bytes[p + 5] << 24);
      partes.push(bytes.subarray(p + 6, p + 6 + largo));
      p += 6 + largo;
    }
    bytes = unir(partes);
  }
  const texto = latin1(bytes);
  let p = texto.indexOf("eexec");
  if (p < 0) throw new Error("Type1 sin eexec");
  p += 5;
  while (/\s/.test(texto[p])) p++;
  let cifrado = bytes.subarray(p);
  if (/^[0-9A-Fa-f\s]{8}/.test(texto.slice(p, p + 8))) {
    const hex = texto.slice(p).replace(/[^0-9A-Fa-f]/g, "");
    cifrado = Uint8Array.from({ length: hex.length >> 1 }, (_, i) => parseInt(hex.substr(i * 2, 2), 16));
  }
  const claro = new Uint8Array(cifrado.length);
  let clave = 55665;
  for (let i = 0; i < cifrado.length; i++) {
    claro[i] = cifrado[i] ^ (clave >> 8);
    clave = ((cifrado[i] + clave) * 52845 + 22719) & 0xffff;
  }
  const dentro = latin1(claro.subarray(4));
  const lenIV = Number(/\/lenIV\s+(\d+)/.exec(dentro)?.[1] ?? 4);
  const largos = new Map();
  const buscar = /\/([^\s/{}[\]()<>%]+)\s+(\d+)\s+(?:RD|-\|)\s/g;
  buscar.lastIndex = Math.max(0, dentro.indexOf("/CharStrings"));
  for (let m; (m = buscar.exec(dentro)); ) {
    largos.set(m[1], Number(m[2]) - lenIV);
    buscar.lastIndex += Number(m[2]);
  }
  // «0 500 hsbw endchar» son unos 5 bytes.
  return { tiene: (nombre) => (largos.get(nombre) || 0) > 6 };
}
function unir(partes) {
  const salida = new Uint8Array(partes.reduce((n, parte) => n + parte.length, 0));
  let p = 0;
  for (const parte of partes) (salida.set(parte, p), (p += parte.length));
  return salida;
}

// ---------------------------------------------------------------------------
// Una fuente del PDF: de código a letra, de letra a código y anchos
// ---------------------------------------------------------------------------
const NUM = (objeto) => (objeto && typeof objeto.asNumber === "function" ? objeto.asNumber() : null);
const NOMBRE = (objeto) => (objeto && typeof objeto.asString === "function" && objeto.constructor && typeof objeto.decodeText === "function" && objeto.asString().startsWith("/") ? objeto.decodeText() : null);

const ESTANDAR14 = [
  [/^(Helvetica|Arial(MT)?)$/, "Helvetica"], [/^(Helvetica-Bold|Arial([,-]Bold)(MT)?)$/, "Helvetica-Bold"],
  [/^(Helvetica-Oblique|Arial([,-]Italic)(MT)?)$/, "Helvetica-Oblique"], [/^(Helvetica-BoldOblique|Arial([,-]BoldItalic)(MT)?)$/, "Helvetica-BoldOblique"],
  [/^(Times-Roman|TimesNewRoman(PS)?(MT)?)$/, "Times-Roman"], [/^(Times-Bold|TimesNewRoman(PS)?[,-]Bold(MT)?)$/, "Times-Bold"],
  [/^(Times-Italic|TimesNewRoman(PS)?[,-]Italic(MT)?)$/, "Times-Italic"], [/^(Times-BoldItalic|TimesNewRoman(PS)?[,-]BoldItalic(MT)?)$/, "Times-BoldItalic"],
  [/^(Courier|CourierNew(PS)?(MT)?)$/, "Courier"], [/^(Courier-Bold|CourierNew(PS)?[,-]Bold(MT)?)$/, "Courier-Bold"],
  [/^(Courier-Oblique|CourierNew(PS)?[,-]Italic(MT)?)$/, "Courier-Oblique"], [/^(Courier-BoldOblique|CourierNew(PS)?[,-]BoldItalic(MT)?)$/, "Courier-BoldOblique"],
];
const estandarDe = (base) => ESTANDAR14.find(([patron]) => patron.test(base.replace(/\s/g, "")))?.[1] || null;

class Fuente {
  constructor(motor, dict, ref) {
    const { lib } = motor;
    const n = (nombre) => dict.lookup(lib.PDFName.of(nombre));
    this.dict = dict;
    this.ref = ref;
    this.vistos = new Set();
    this.programa = undefined;
    this.motor = motor;
    this.base = (NOMBRE(n("BaseFont")) || "").replace(/^[A-Z]{6}\+/, "");
    this.tipo = NOMBRE(n("Subtype"));
    this.anchos = new Map();
    this.bytesPorCodigo = 1;
    this.motivo = "";
    const toUnicode = n("ToUnicode");
    let mapa = null;
    try {
      if (toUnicode instanceof lib.PDFRawStream) mapa = leerToUnicode(latin1(motor.decodificar(toUnicode)));
    } catch {}
    if (this.tipo === "Type3") {
      this.motivo = "type3";
      this.#anchosSimples(n, lib, 0);
      this.letras = new Map();
      return;
    }
    if (this.tipo === "Type0") {
      const hija = n("DescendantFonts")?.lookup?.(0);
      this.bytesPorCodigo = 2;
      this.hija = hija;
      this.descriptor = hija?.lookup(lib.PDFName.of("FontDescriptor"));
      const codificacion = n("Encoding");
      if (!hija || NOMBRE(codificacion) !== "Identity-H") this.motivo = NOMBRE(codificacion)?.endsWith("V") ? "vertical" : "codificacion";
      if (!mapa?.size) this.motivo ||= "sin-letras";
      this.anchoPorDefecto = NUM(hija?.lookup(lib.PDFName.of("DW"))) ?? 1000;
      const w = hija?.lookup(lib.PDFName.of("W"));
      if (w instanceof lib.PDFArray) {
        for (let i = 0; i < w.size(); ) {
          const primero = NUM(w.lookup(i));
          const segundo = w.lookup(i + 1);
          if (segundo instanceof lib.PDFArray) {
            for (let k = 0; k < segundo.size(); k++) this.anchos.set(primero + k, NUM(segundo.lookup(k)) ?? 0);
            i += 2;
          } else {
            const ancho = NUM(w.lookup(i + 2)) ?? 0;
            for (let c = Math.max(0, primero ?? 0); c <= Math.min(NUM(segundo) ?? -1, 0xffff); c++) this.anchos.set(c, ancho);
            i += 3;
          }
        }
      }
      this.letras = new Map([...(mapa || [])].map(([codigo, texto]) => [codigo, limpiarLetra(texto)]));
      return;
    }
    // Fuente simple: un byte por letra.
    this.descriptor = n("FontDescriptor");
    this.estandar = this.#incrustada() ? null : estandarDe(this.base);
    const enc = n("Encoding");
    const simbolica = Boolean((NUM(this.descriptor?.lookup?.(lib.PDFName.of("Flags"))) ?? 0) & 4);
    let base = NOMBRE(enc);
    const diferencias = new Map();
    if (enc instanceof lib.PDFDict) {
      base = NOMBRE(enc.lookup(lib.PDFName.of("BaseEncoding")));
      const lista = enc.lookup(lib.PDFName.of("Differences"));
      let codigo = 0;
      if (lista instanceof lib.PDFArray)
        for (let i = 0; i < lista.size(); i++) {
          const dato = lista.lookup(i);
          if (NUM(dato) !== null) codigo = NUM(dato);
          else diferencias.set(codigo++, NOMBRE(dato));
        }
    }
    // Sin codificación declarada solo se sabe la de las fuentes estándar; en una
    // incrustada manda la suya, y ahí las letras salen de ToUnicode.
    if (!base && this.estandar) base = "StandardEncoding";
    if (!base && !simbolica && !this.#incrustada()) base = "StandardEncoding";
    if (!base && enc instanceof lib.PDFDict && !simbolica) base = "StandardEncoding";
    this.codificacion = base;
    this.nombres = new Map();
    this.letras = new Map();
    for (let codigo = 0; codigo < 256; codigo++) {
      const enBase = base ? letraEnBase(base, codigo) : null;
      const nombre = diferencias.get(codigo) || (enBase ? nombreDeLetra(limpiarLetra(enBase) || "") : null);
      if (nombre) this.nombres.set(codigo, nombre);
      const texto = (mapa?.has(codigo) && limpiarLetra(mapa.get(codigo))) || limpiarLetra(diferencias.has(codigo) ? letraDeNombre(diferencias.get(codigo)) : enBase);
      if (texto) this.letras.set(codigo, texto);
    }
    this.#anchosSimples(n, lib, NUM(this.descriptor?.lookup?.(lib.PDFName.of("MissingWidth"))) ?? 0);
    if (this.estandar && !this.anchos.size) {
      const metrica = motor.metrica(this.estandar);
      for (const [codigo, nombre] of this.nombres) this.anchos.set(codigo, metrica.getWidthOfGlyph(nombre) ?? 0);
    } else if (!this.anchos.size) this.motivo ||= "sin-anchos";
    if (!this.letras.size) this.motivo ||= "sin-letras";
  }
  #incrustada() {
    const d = this.descriptor;
    const { PDFName } = this.motor.lib;
    return Boolean(d?.lookup && ["FontFile", "FontFile2", "FontFile3"].some((nombre) => d.lookup(PDFName.of(nombre))));
  }
  #anchosSimples(n, lib, porDefecto) {
    this.anchoPorDefecto = porDefecto;
    const lista = n("Widths");
    const primero = NUM(n("FirstChar")) ?? 0;
    if (lista instanceof lib.PDFArray) for (let i = 0; i < lista.size(); i++) this.anchos.set(primero + i, NUM(lista.lookup(i)) ?? 0);
  }
  letra(codigo) { return this.letras.get(codigo) ?? null; }
  ancho(codigo) { return this.anchos.get(codigo) ?? this.anchoPorDefecto ?? 0; }

  #abrirPrograma() {
    if (this.programa !== undefined) return this.programa;
    this.programa = null;
    const { lib } = this.motor;
    try {
      const archivo = (nombre) => this.descriptor?.lookup?.(lib.PDFName.of(nombre));
      const uno = archivo("FontFile"), dos = archivo("FontFile2"), tres = archivo("FontFile3");
      if (dos) this.programa = { sfnt: leerSfnt(this.motor.decodificar(dos)) };
      else if (tres) {
        const bytes = this.motor.decodificar(tres);
        const esSfnt = latin1(bytes.subarray(0, 4)) === "OTTO" || (bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0);
        const sfnt = esSfnt ? leerSfnt(bytes) : null;
        this.programa = sfnt?.dibujado ? { sfnt } : { cff: sfnt ? sfnt.cff : leerCff(bytes) };
      } else if (uno) this.programa = { type1: leerType1(this.motor.decodificar(uno)) };
    } catch {
      this.programa = null; // Se aceptarán solo las letras ya usadas en la página.
    }
    return this.programa;
  }
  // ¿La fuente incrustada trae el dibujo de este código?
  #dibuja(codigo) {
    if (this.vistos.has(codigo)) return true;
    if (this.tipo !== "Type0" && !this.#incrustada()) return true;
    const programa = this.#abrirPrograma();
    if (!programa) return false;
    try {
      const { lib } = this.motor;
      if (this.tipo === "Type0") {
        let gid = codigo;
        if (programa.cff) return programa.cff.dibujado(programa.cff.gidDeCid(codigo));
        const mapa = this.hija.lookup(lib.PDFName.of("CIDToGIDMap"));
        if (mapa instanceof lib.PDFRawStream) {
          this.cidAGid ||= this.motor.decodificar(mapa);
          gid = (this.cidAGid[codigo * 2] << 8) | this.cidAGid[codigo * 2 + 1];
        }
        return programa.sfnt.dibujado(gid);
      }
      const nombre = this.nombres.get(codigo);
      if (programa.type1) return Boolean(nombre) && programa.type1.tiene(nombre);
      if (programa.cff) return Boolean(nombre) && programa.cff.dibujado(programa.cff.gidDeNombre(nombre));
      const { cmap, buscar, dibujado } = programa.sfnt;
      const letra = nombre && letraDeNombre(nombre);
      const [unicode, simbolo, mac] = [cmap(3, 1), cmap(3, 0), cmap(1, 0)];
      if (this.codificacion && unicode && letra) return dibujado(buscar(unicode, letra.codePointAt(0)));
      if (simbolo) return dibujado(buscar(simbolo, codigo) || buscar(simbolo, 0xf000 + codigo));
      return Boolean(mac && !this.codificacion && dibujado(buscar(mac, codigo)));
    } catch {
      return false;
    }
  }
  // Código con el que se escribe una letra, o null si esta fuente no la trae.
  codigoPara(letra) {
    this.inverso ||= new Map();
    if (this.inverso.has(letra)) return this.inverso.get(letra);
    const candidatos = [];
    for (const [codigo, texto] of this.letras) if (texto === letra && this.ancho(codigo) > 0) candidatos.push(codigo);
    candidatos.sort((a, b) => this.vistos.has(b) - this.vistos.has(a));
    const codigo = candidatos.find((c) => (letra === " " && (this.vistos.has(c) || !this.#incrustada() || this.anchos.has(c))) || this.#dibuja(c)) ?? null;
    this.inverso.set(letra, codigo);
    return codigo;
  }
  escribir(codigo) {
    return codigo.toString(16).padStart(this.bytesPorCodigo * 2, "0");
  }
  // La estándar que más se le parece.
  parecida() {
    if (this.estandar) return this.estandar;
    const { lib } = this.motor;
    const flags = NUM(this.descriptor?.lookup?.(lib.PDFName.of("Flags"))) ?? 0;
    const nombre = this.base;
    const fija = Boolean(flags & 1) || /mono|courier|consol|typewriter|cmtt/i.test(nombre);
    const sans = /sans|arial|helvet|calibri|verdana|roboto|segoe|tahoma|grotesk|gothic|cmss|lato|inter\b/i.test(nombre);
    const serif = !sans && (Boolean(flags & 2) || /times|serif|roman|garamond|georgia|cambria|palat|minion|book|^cm[rbt]|^lmr|^sfr|nimbusrom/i.test(nombre));
    const negrita = Boolean(flags & (1 << 18)) || /bold|black|heavy|semibold|demi|^cmbx|^sfbx|medi$/i.test(nombre) || (NUM(this.descriptor?.lookup?.(lib.PDFName.of("FontWeight"))) ?? 400) >= 600;
    const cursiva = Boolean(flags & 64) || /ital|obli|^cmti|^sfti/i.test(nombre);
    if (serif && !fija) return `Times-${negrita ? (cursiva ? "BoldItalic" : "Bold") : cursiva ? "Italic" : "Roman"}`;
    const estilo = `${negrita ? "Bold" : ""}${cursiva ? "Oblique" : ""}`;
    return `${fija ? "Courier" : "Helvetica"}${estilo ? `-${estilo}` : ""}`;
  }
}

// Fuente estándar añadida para lo que la original no trae.
class FuenteAnadida {
  constructor(motor, nombre) {
    this.base = nombre;
    this.anadida = true;
    this.metrica = motor.metrica(nombre);
    this.bytesPorCodigo = 1;
  }
  codigoPara(letra) {
    const codigo = codigoWinAnsi(letra);
    return codigo !== null && this.ancho(codigo) > 0 ? codigo : null;
  }
  ancho(codigo) {
    const nombre = nombreDeLetra(limpiarLetra(letraEnBase("WinAnsiEncoding", codigo)) || "");
    return (nombre && this.metrica.getWidthOfGlyph(nombre)) || 0;
  }
  escribir(codigo) { return codigo.toString(16).padStart(2, "0"); }
}

// ---------------------------------------------------------------------------
// Operadores del contenido, con el sitio exacto que ocupan
// ---------------------------------------------------------------------------
const BLANCO = new Uint8Array(256);
for (const c of [0, 9, 10, 12, 13, 32]) BLANCO[c] = 1;
const CORTE = new Uint8Array(256);
for (const c of "()<>[]{}/%") CORTE[c.charCodeAt(0)] = 1;
const hexa = (c) => (c >= 48 && c <= 57 ? c - 48 : c >= 65 && c <= 70 ? c - 55 : c >= 97 && c <= 102 ? c - 87 : -1);

// Devuelve [{ op, args, ini, fin }]. Los argumentos: números, { n: "/Nombre" },
// { s: Uint8Array }, { a: [...] }, { d: Map, ini, fin }.
export function leerOperadores(b) {
  const ops = [];
  let p = 0;
  const saltar = () => {
    while (p < b.length) {
      if (BLANCO[b[p]]) p++;
      else if (b[p] === 37) while (p < b.length && b[p] !== 10 && b[p] !== 13) p++;
      else break;
    }
  };
  const cadena = () => {
    const salida = [];
    let nivel = 1;
    p++;
    while (p < b.length) {
      let c = b[p++];
      if (c === 92) {
        c = b[p++];
        const especial = { 110: 10, 114: 13, 116: 9, 98: 8, 102: 12 }[c];
        if (especial !== undefined) salida.push(especial);
        else if (c >= 48 && c <= 55) {
          let valor = c - 48;
          for (let i = 0; i < 2 && b[p] >= 48 && b[p] <= 55; i++) valor = valor * 8 + b[p++] - 48;
          salida.push(valor & 255);
        } else if (c === 13) (b[p] === 10 && p++);
        else if (c !== 10) salida.push(c);
      } else if (c === 40) (nivel++, salida.push(c));
      else if (c === 41) {
        if (!--nivel) break;
        salida.push(c);
      } else salida.push(c);
    }
    return { s: Uint8Array.from(salida) };
  };
  const hex = () => {
    const salida = [];
    let alto = -1;
    p++;
    while (p < b.length && b[p] !== 62) {
      const v = hexa(b[p++]);
      if (v < 0) continue;
      if (alto < 0) alto = v;
      else (salida.push(alto * 16 + v), (alto = -1));
    }
    if (alto >= 0) salida.push(alto * 16);
    p++;
    return { s: Uint8Array.from(salida) };
  };
  const palabra = () => {
    const ini = p;
    while (p < b.length && !BLANCO[b[p]] && !CORTE[b[p]]) p++;
    return latin1(b.subarray(ini, p));
  };
  // Un objeto, o { op } si es una palabra suelta.
  const objeto = (nivel = 0) => {
    const c = b[p];
    if (c === 40) return cadena();
    if (c === 47) return (p++, { n: `/${palabra()}` });
    if (c === 60 && b[p + 1] === 60) {
      const ini = p;
      p += 2;
      const d = new Map();
      for (saltar(); p < b.length && b[p] !== 62; saltar()) {
        const antes = p;
        const clave = objeto(nivel + 1);
        saltar();
        const valor = objeto(nivel + 1);
        if (clave?.n) d.set(clave.n, valor);
        if (p === antes) p++;
      }
      p += 2;
      return { d, ini, fin: p };
    }
    if (c === 60) return hex();
    if (c === 91 && nivel < 40) {
      p++;
      const a = [];
      for (saltar(); p < b.length && b[p] !== 93; saltar()) {
        const antes = p;
        a.push(objeto(nivel + 1));
        if (p === antes) p++;
      }
      p++;
      return { a };
    }
    if (CORTE[c]) return (p++, { basura: true });
    const texto = palabra();
    if (/^[+-]?[\d.]/.test(texto) || /^[+-]{2,}\d/.test(texto)) {
      const numero = Number(texto);
      return Number.isFinite(numero) ? numero : parseFloat(texto.replace(/^[+-]+/, (s) => (s.includes("-") ? "-" : ""))) || 0;
    }
    if (texto === "true" || texto === "false" || texto === "null") return { palabra: texto };
    return { op: texto };
  };
  let args = [];
  let ini = -1;
  for (saltar(); p < b.length; saltar()) {
    const desde = p;
    const dato = objeto();
    if (ini < 0) ini = desde;
    if (dato?.op === undefined) {
      args.push(dato);
      if (args.length > 64) args.shift();
      continue;
    }
    if (dato.op === "BI") {
      // Imagen dentro del contenido: diccionario, ID, datos y EI.
      for (saltar(); p < b.length; saltar()) {
        const dentro = objeto();
        if (dentro?.op === "ID") break;
      }
      p++;
      for (; p < b.length; p++) {
        if (b[p] !== 69 || b[p + 1] !== 73 || !BLANCO[b[p - 1]]) continue;
        if (p + 2 < b.length && !BLANCO[b[p + 2]]) continue;
        const cola = b.subarray(p + 2, p + 14);
        if (cola.every((c) => c === 10 || c === 13 || c === 9 || (c >= 32 && c < 127))) break;
      }
      p += 2;
    }
    ops.push({ op: dato.op, args, ini, fin: Math.min(p, b.length) });
    args = [];
    ini = -1;
  }
  return ops;
}

// ---------------------------------------------------------------------------
// Geometría
// ---------------------------------------------------------------------------
const IDENTIDAD = [1, 0, 0, 1, 0, 0];
const por = (m, n) => [m[0] * n[0] + m[1] * n[2], m[0] * n[1] + m[1] * n[3], m[2] * n[0] + m[3] * n[2], m[2] * n[1] + m[3] * n[3], m[4] * n[0] + m[5] * n[2] + n[4], m[4] * n[1] + m[5] * n[3] + n[5]];
const punto = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const caja = (puntos) => [Math.min(...puntos.map((q) => q[0])), Math.min(...puntos.map((q) => q[1])), Math.max(...puntos.map((q) => q[0])), Math.max(...puntos.map((q) => q[1]))];
const cruzar = (a, b) => (a ? [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])] : b);
const mediana = (valores) => (valores.length ? [...valores].sort((a, b) => a - b)[valores.length >> 1] : null);

export const MOTIVOS = {
  type3: "Esta línea usa letras dibujadas a mano por el programa que creó el PDF (fuente Type 3) y no se pueden escribir otras nuevas.",
  vertical: "El texto en vertical todavía no se puede corregir.",
  codificacion: "Esta línea usa una codificación de letras que todavía no se sabe escribir.",
  "sin-letras": "El PDF no dice qué letras son las de esta línea, así que no se puede cambiar con seguridad.",
  "sin-anchos": "A la fuente de esta línea le faltan las medidas de sus letras.",
  recorte: "Este texto se usa como recorte de un dibujo y no se puede cambiar.",
  escritura: "Este tipo de escritura (árabe, hebreo, índico…) todavía no se puede corregir.",
  reflejado: "Este texto está reflejado y no se puede corregir.",
  imagen: "Este texto está debajo de una imagen: lo que se ve es la imagen, y cambiar el texto no la cambiaría.",
  doble: "Hay otro texto distinto en el mismo sitio (normalmente, un reconocimiento de texto). Cambiar solo uno dejaría el antiguo.",
  recurso: "Este texto está marcado de una forma que impediría borrar el antiguo del todo.",
};

// ---------------------------------------------------------------------------
// El documento abierto para corregir
// ---------------------------------------------------------------------------
export async function abrirCorreccion(lib, bytes) {
  let doc;
  try {
    doc = await lib.PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false, parseSpeed: lib.ParseSpeeds?.Fastest });
  } catch (error) {
    throw new CorreccionError("danado", "Este PDF tiene la estructura dañada y no se puede reescribir con seguridad.");
  }
  return new Correccion(lib, doc, bytes);
}

export class Correccion {
  constructor(lib, doc, bytes) {
    this.lib = lib;
    this.doc = doc;
    this.bytes = bytes;
    try {
      this.paginas = doc.getPages();
    } catch {
      throw new CorreccionError("danado", "Este PDF tiene la estructura dañada y no se puede reescribir con seguridad.");
    }
    this.fuentes = new Map();
    this.metricas = new Map();
    this.anadidas = new Map();
    this.analizadas = new Map();
    const nombre = (texto) => lib.PDFName.of(texto);
    this.n = nombre;
    if (doc.isEncrypted) throw new CorreccionError("protegido", "Este PDF está protegido y no se puede corregir. Necesitas una copia sin protección.");
    const formulario = this.#mirar(doc.catalog, "AcroForm");
    if (formulario instanceof lib.PDFDict && formulario.has(nombre("XFA"))) throw new CorreccionError("xfa", "Este PDF es un formulario XFA: lo que se ve lo genera el formulario, no la página, y no se puede corregir.");
    this.firmado = this.#firmas().length > 0 || doc.catalog.has(nombre("Perms"));
    const nombres = this.#mirar(doc.catalog, "Names");
    this.adjuntos = Boolean(nombres instanceof lib.PDFDict && nombres.has(nombre("EmbeddedFiles"))) || doc.catalog.has(nombre("AF"));
    // Capas apagadas de serie: su texto no se ve.
    this.apagadas = new Set();
    const capas = this.#mirar(doc.catalog, "OCProperties");
    const inicio = this.#mirar(capas, "D");
    const lista = (dato) => (dato instanceof lib.PDFArray ? dato.asArray().map(String) : []);
    if (NOMBRE(this.#mirar(inicio, "BaseState")) === "OFF") for (const ref of lista(this.#mirar(capas, "OCGs"))) this.apagadas.add(ref);
    for (const ref of lista(this.#mirar(inicio, "ON"))) this.apagadas.delete(ref);
    for (const ref of lista(this.#mirar(inicio, "OFF"))) this.apagadas.add(ref);
  }
  // Una capa, o un grupo de capas (OCMD) con todas apagadas.
  #apagada(ref) {
    if (!(ref instanceof this.lib.PDFRef) || !this.apagadas.size) return false;
    if (this.apagadas.has(ref.toString())) return true;
    const dict = this.doc.context.lookup(ref);
    if (NOMBRE(this.#mirar(dict, "Type")) !== "OCMD") return false;
    const suyas = dict.get(this.n("OCGs"));
    const lista = suyas instanceof this.lib.PDFArray ? suyas.asArray() : [suyas];
    return lista.length > 0 && lista.every((otra) => otra && this.apagadas.has(otra.toString()));
  }
  #mirar(dict, clave) {
    try {
      return dict instanceof this.lib.PDFDict ? dict.lookup(this.n(clave)) : undefined;
    } catch {
      return undefined;
    }
  }
  #firmas() {
    const { lib } = this;
    const salida = [];
    const vistos = new Set();
    const mirar = (campos, tipo) => {
      if (!(campos instanceof lib.PDFArray)) return;
      for (let i = 0; i < campos.size(); i++) {
        const campo = campos.lookup(i);
        if (!(campo instanceof lib.PDFDict) || vistos.has(campo)) continue;
        vistos.add(campo);
        const suyo = NOMBRE(this.#mirar(campo, "FT")) || tipo;
        if (suyo === "Sig" && campo.has(this.n("V"))) salida.push(campo);
        mirar(this.#mirar(campo, "Kids"), suyo);
      }
    };
    mirar(this.#mirar(this.#mirar(this.doc.catalog, "AcroForm"), "Fields"), null);
    return salida;
  }
  decodificar(stream) {
    if (!(stream instanceof this.lib.PDFRawStream)) return stream.getUnencodedContents?.() ?? stream.getContents();
    return this.lib.decodePDFRawStream(stream).decode();
  }
  metrica(nombre) {
    if (!this.metricas.has(nombre)) this.metricas.set(nombre, this.lib.StandardFontEmbedder.for(nombre).font);
    return this.metricas.get(nombre);
  }
  fuente(dict, ref) {
    if (!this.fuentes.has(dict)) this.fuentes.set(dict, new Fuente(this, dict, ref));
    return this.fuentes.get(dict);
  }
  // Otras copias recortadas de la misma fuente dentro del PDF: a menudo una
  // página trae las letras que a otra le faltan.
  #hermanas(fuente) {
    if (fuente.hermanas) return fuente.hermanas;
    fuente.hermanas = [];
    if (!fuente.base) return fuente.hermanas;
    const { PDFDict } = this.lib;
    let miradas = 0;
    for (const [ref, objeto] of this.doc.context.enumerateIndirectObjects()) {
      if (!(objeto instanceof PDFDict) || objeto === fuente.dict || NOMBRE(objeto.get(this.n("Type"))) !== "Font" || !objeto.has(this.n("BaseFont"))) continue;
      if ((NOMBRE(this.#mirar(objeto, "BaseFont")) || "").replace(/^[A-Z]{6}\+/, "") !== fuente.base || /^CIDFont/.test(NOMBRE(this.#mirar(objeto, "Subtype")) || "")) continue;
      if (++miradas > 24) break;
      try {
        const otra = this.fuente(objeto, ref);
        if (!otra.motivo) fuente.hermanas.push(otra);
      } catch {}
    }
    return fuente.hermanas;
  }

  // ---- Lectura de una página ----
  analizar(numero) {
    if (this.analizadas.has(numero)) return this.analizadas.get(numero);
    let pagina;
    try {
      pagina = this.#leerPagina(numero);
    } catch (error) {
      if (error instanceof CorreccionError) throw error;
      console.warn("No se pudo leer la página para corregirla", error);
      throw new CorreccionError("contenido", "El contenido de esta página está dañado y no se puede leer.");
    }
    this.analizadas.set(numero, pagina);
    return pagina;
  }
  #contenido(hoja) {
    const { lib } = this;
    const dato = hoja.lookup(this.n("Contents"));
    const partes = [];
    const anadir = (stream) => {
      if (!(stream instanceof lib.PDFStream)) return;
      const parametros = this.#mirar(stream.dict, "DecodeParms");
      if ((NUM(this.#mirar(parametros, "Predictor")) ?? 1) > 1) throw new CorreccionError("contenido", "El contenido de esta página está comprimido de una forma que no se sabe leer.");
      partes.push(this.decodificar(stream), Uint8Array.of(10));
    };
    if (dato instanceof lib.PDFArray) for (let i = 0; i < dato.size(); i++) anadir(dato.lookup(i));
    else anadir(dato);
    return unir(partes);
  }
  #leerPagina(numero) {
    const { lib } = this;
    const pdfPagina = this.paginas[numero - 1];
    if (!pdfPagina) throw new CorreccionError("pagina", "Esa página no existe.");
    const hoja = pdfPagina.node;
    const { x, y, width, height } = pdfPagina.getCropBox();
    const pagina = { numero, hoja, caja: [x, y, x + width, y + height], muestras: [], trazos: [], imagenes: [], lineas: [], motivo: "" };
    let bytes;
    try {
      bytes = this.#contenido(hoja);
    } catch (error) {
      if (error instanceof CorreccionError) throw error;
      throw new CorreccionError("contenido", "El contenido de esta página está dañado y no se puede leer.");
    }
    if (bytes.length > MAX_CONTENIDO) throw new CorreccionError("grande", "Esta página tiene demasiado dibujo para corregirla aquí.");
    let recursos = hoja.Resources?.() || hoja.lookup(this.n("Resources"));
    if (!(recursos instanceof lib.PDFDict)) recursos = this.doc.context.obj({});
    pagina.raiz = { bytes, recursos, hijos: new Map(), usos: new Map(), nivel: 0 };
    let pasos = 0;
    this.#recorrer(pagina, pagina.raiz, { ctm: IDENTIDAD, fuente: null, fnombre: null, fs: 0, tc: 0, tw: 0, th: 1, tl: 0, ts: 0, tr: 0, opaco: 1, clip: pagina.caja }, { marcas: [], orden: () => pasos++ });
    this.#agrupar(pagina);
    return pagina;
  }

  #recorrer(pagina, nodo, estado, contexto) {
    const { lib } = this;
    const { orden } = contexto;
    nodo.ops = leerOperadores(nodo.bytes);
    const recurso = (grupo, nombre) => {
      const dict = this.#mirar(nodo.recursos, grupo);
      if (!(dict instanceof lib.PDFDict)) return [];
      const clave = lib.PDFName.of(nombre.slice(1));
      const crudo = dict.get(clave);
      return [this.#mirar(dict, nombre.slice(1)), crudo instanceof lib.PDFRef ? crudo : null];
    };
    const pila = [];
    const marcas = [...contexto.marcas];
    let e = { ...estado };
    let tm = IDENTIDAD,
      tlm = IDENTIDAD;
    let x = 0,
      y = 0,
      x0 = 0,
      y0 = 0;
    let camino = [];
    let recortar = false;
    const linea = (ax, ay, bx, by) => {
      if (camino.length < 4000) camino.push([...punto(e.ctm, ax, ay), ...punto(e.ctm, bx, by)]);
    };
    const pintar = (visible) => {
      if (recortar && camino.length) e.clip = cruzar(e.clip, caja(camino.flatMap((t) => [[t[0], t[1]], [t[2], t[3]]])));
      if (visible && !marcas.some((m) => m.oculta) && pagina.trazos.length < 40000) for (const t of camino) pagina.trazos.push(t);
      camino = [];
      recortar = false;
    };
    const num = (args, n) => (args.length >= n && args.slice(-n).every((v) => typeof v === "number") ? args.slice(-n) : null);
    const mostrar = (indice, partes) => {
      const f = e.fuente;
      const muestra = { nodo, op: indice, m: por(tm, e.ctm), fuente: f, fnombre: e.fnombre, fs: e.fs, tc: e.tc, tw: e.tw, th: e.th, ts: e.ts, tr: e.tr, opaco: e.opaco, clip: e.clip, glifos: [], largo: 0, orden: orden(), mcid: marcas.findLast((m) => m.mcid !== undefined)?.mcid, actual: marcas.filter((m) => m.actual), oculta: marcas.some((m) => m.oculta), nivel: nodo.nivel };
      let largo = 0;
      for (const parte of partes) {
        if (typeof parte === "number") largo -= (parte / 1000) * e.fs * e.th;
        else if (parte?.s && f) {
          const paso = f.bytesPorCodigo;
          for (let i = 0; i + paso <= parte.s.length; i += paso) {
            const codigo = paso === 1 ? parte.s[i] : parte.s[i] * 256 + parte.s[i + 1];
            const ancho = (f.ancho(codigo) / 1000) * e.fs * e.th;
            const avance = ancho + (e.tc + (paso === 1 && codigo === 32 ? e.tw : 0)) * e.th;
            const letra = f.letra(codigo);
            if (letra !== null) f.vistos.add(codigo);
            muestra.glifos.push({ muestra, i: muestra.glifos.length, codigo, letra, x: largo, ancho, avance });
            largo += avance;
          }
        }
      }
      muestra.largo = largo;
      tm = por([1, 0, 0, 1, largo, 0], tm);
      if (muestra.glifos.length) pagina.muestras.push(muestra);
    };
    const salto = (tx, ty) => {
      tlm = por([1, 0, 0, 1, tx, ty], tlm);
      tm = tlm;
    };
    for (let i = 0; i < nodo.ops.length; i++) {
      const { op, args } = nodo.ops[i];
      let v;
      switch (op) {
        case "q": pila.push({ ...e }); break;
        case "Q": if (pila.length) e = pila.pop(); break;
        case "cm": if ((v = num(args, 6))) e.ctm = por(v, e.ctm); break;
        case "BT": tm = tlm = IDENTIDAD; break;
        case "Tf": {
          const nombre = args.at(-2)?.n;
          if (!nombre) break;
          const [dict, ref] = recurso("Font", nombre);
          e.fuente = dict instanceof lib.PDFDict ? this.fuente(dict, ref) : null;
          e.fnombre = nombre;
          e.fs = typeof args.at(-1) === "number" ? args.at(-1) : 0;
          break;
        }
        case "gs": {
          const [dict] = args[0]?.n ? recurso("ExtGState", args[0].n) : [];
          const opacidad = NUM(this.#mirar(dict, "ca"));
          if (opacidad !== null) e.opaco = opacidad;
          const fuente = this.#mirar(dict, "Font");
          if (fuente instanceof lib.PDFArray) {
            const suya = fuente.lookup(0);
            e.fuente = suya instanceof lib.PDFDict ? this.fuente(suya, null) : null;
            e.fnombre = null; // Sin nombre no se puede volver a poner.
            e.fs = NUM(fuente.lookup(1)) ?? 0;
          }
          break;
        }
        case "Tc": if ((v = num(args, 1))) e.tc = v[0]; break;
        case "Tw": if ((v = num(args, 1))) e.tw = v[0]; break;
        case "Tz": if ((v = num(args, 1))) e.th = v[0] / 100; break;
        case "TL": if ((v = num(args, 1))) e.tl = v[0]; break;
        case "Ts": if ((v = num(args, 1))) e.ts = v[0]; break;
        case "Tr": if ((v = num(args, 1))) e.tr = v[0]; break;
        case "Td": if ((v = num(args, 2))) salto(v[0], v[1]); break;
        case "TD": if ((v = num(args, 2))) (e.tl = -v[1]), salto(v[0], v[1]); break;
        case "Tm": if ((v = num(args, 6))) tm = tlm = v; break;
        case "T*": salto(0, -e.tl); break;
        case "Tj": mostrar(i, args.slice(-1)); break;
        case "TJ": mostrar(i, args.at(-1)?.a || []); break;
        case "'": salto(0, -e.tl); mostrar(i, args.slice(-1)); break;
        case '"':
          if (typeof args.at(-3) === "number") e.tw = args.at(-3);
          if (typeof args.at(-2) === "number") e.tc = args.at(-2);
          salto(0, -e.tl);
          mostrar(i, args.slice(-1));
          break;
        case "m": if ((v = num(args, 2))) ([x, y] = v), ([x0, y0] = v); break;
        case "l": if ((v = num(args, 2))) linea(x, y, v[0], v[1]), ([x, y] = v); break;
        case "c": if ((v = num(args, 6))) linea(x, y, v[4], v[5]), (x = v[4]), (y = v[5]); break;
        case "v": case "y": if ((v = num(args, 4))) linea(x, y, v[2], v[3]), (x = v[2]), (y = v[3]); break;
        case "h": linea(x, y, x0, y0), (x = x0), (y = y0); break;
        case "re":
          if ((v = num(args, 4))) {
            const [rx, ry, rw, rh] = v;
            linea(rx, ry, rx + rw, ry);
            linea(rx + rw, ry, rx + rw, ry + rh);
            linea(rx + rw, ry + rh, rx, ry + rh);
            linea(rx, ry + rh, rx, ry);
            [x, y, x0, y0] = [rx, ry, rx, ry];
          }
          break;
        case "W": case "W*": recortar = true; break;
        case "S": case "s": case "f": case "F": case "f*": case "B": case "B*": case "b": case "b*": pintar(true); break;
        case "n": pintar(false); break;
        case "BMC": marcas.push({}); break;
        case "BDC": {
          const marca = { op: i, nodo };
          const dato = args.at(-1);
          if (dato?.d) {
            if (typeof dato.d.get("/MCID") === "number") marca.mcid = dato.d.get("/MCID");
            if (dato.d.has("/ActualText") || dato.d.has("/Alt") || dato.d.has("/E")) marca.actual = "aqui";
          } else if (dato?.n) {
            const [dict, ref] = recurso("Properties", dato.n);
            if (args[0]?.n === "/OC" && this.#apagada(ref)) marca.oculta = true;
            const mcid = NUM(this.#mirar(dict, "MCID"));
            if (mcid !== null) marca.mcid = mcid;
            if (this.#mirar(dict, "ActualText")) marca.actual = "recurso";
          }
          marcas.push(marca);
          break;
        }
        case "EMC": if (marcas.length > contexto.marcas.length) marcas.pop(); break;
        case "BI": this.#anotarImagen(pagina, e, orden(), false); break;
        case "Do": {
          const nombre = args.at(-1)?.n;
          if (!nombre) break;
          nodo.usos.set(nombre, (nodo.usos.get(nombre) || 0) + 1);
          const [objeto, ref] = recurso("XObject", nombre);
          if (!(objeto instanceof lib.PDFStream)) break;
          const capa = objeto.dict.get(this.n("OC"));
          const oculta = marcas.some((m) => m.oculta) || this.#apagada(capa);
          const tipo = NOMBRE(this.#mirar(objeto.dict, "Subtype"));
          if (tipo === "Image") {
            if (!oculta) this.#anotarImagen(pagina, e, orden(), objeto.dict.has(this.n("SMask")) || objeto.dict.has(this.n("Mask")) || String(this.#mirar(objeto.dict, "ImageMask")) === "true");
          } else if (tipo === "Form" && nodo.nivel < MAX_ANIDADO && !this.#enCurso(nodo, ref)) {
            const lista = (clave, n) => {
              const dato = this.#mirar(objeto.dict, clave);
              const numeros = dato instanceof lib.PDFArray ? dato.asArray().map((_, k) => NUM(dato.lookup(k))) : [];
              return numeros.length === n && numeros.every((k) => k !== null) ? numeros : null;
            };
            const ctm = por(lista("Matrix", 6) || IDENTIDAD, e.ctm);
            const suya = lista("BBox", 4);
            const clip = suya ? cruzar(e.clip, caja([punto(ctm, suya[0], suya[1]), punto(ctm, suya[2], suya[1]), punto(ctm, suya[2], suya[3]), punto(ctm, suya[0], suya[3])])) : e.clip;
            const recursos = this.#mirar(objeto.dict, "Resources");
            const hijo = { recursos: recursos instanceof lib.PDFDict ? recursos : nodo.recursos, hijos: new Map(), usos: new Map(), nivel: nodo.nivel + 1, padre: nodo, enOp: i, nombre, objeto, ref };
            try {
              hijo.bytes = this.decodificar(objeto);
            } catch {
              break;
            }
            nodo.hijos.set(i, hijo);
            this.#recorrer(pagina, hijo, { ...e, ctm, clip }, { marcas: oculta ? [...marcas, { oculta: true }] : marcas, orden });
          }
          break;
        }
      }
    }
  }
  #enCurso(nodo, ref) {
    for (let actual = nodo; actual; actual = actual.padre) if (ref && actual.ref === ref) return true;
    return false;
  }
  #anotarImagen(pagina, e, orden, transparente) {
    const esquinas = [punto(e.ctm, 0, 0), punto(e.ctm, 1, 0), punto(e.ctm, 1, 1), punto(e.ctm, 0, 1)];
    pagina.imagenes.push({ caja: cruzar(e.clip, caja(esquinas)), orden, transparente });
    if (pagina.trazos.length < 40000) for (let i = 0; i < 4; i++) pagina.trazos.push([...esquinas[i], ...esquinas[(i + 1) % 4]]);
  }

  // ---- De letras sueltas a líneas ----
  #agrupar(pagina) {
    const trozos = [];
    for (const muestra of pagina.muestras) {
      const { m, fs, th, fuente } = muestra;
      const largo = Math.hypot(m[0], m[1]);
      const signo = Math.sign(fs * th) || 1;
      if (!fuente || !largo || !fs || !th || !Number.isFinite(largo) || muestra.oculta) continue;
      const dir = [(m[0] / largo) * signo, (m[1] / largo) * signo];
      const normal = [-dir[1], dir[0]];
      // Altura hacia arriba de la letra, medida en perpendicular a la línea.
      const alto = (m[2] * normal[0] + m[3] * normal[1]) * fs;
      const escala = largo * signo;
      const origen = punto(m, 0, muestra.ts);
      Object.assign(muestra, { dir, normal, alto: Math.abs(alto), escala, a0: origen[0] * dir[0] + origen[1] * dir[1], base: origen[0] * normal[0] + origen[1] * normal[1], em: Math.abs(fs * th) * largo, reflejada: alto < 0 });
      if (!(muestra.alto > 0.01)) continue;
      let trozo = null;
      let finTinta = 0;
      for (const glifo of muestra.glifos) {
        glifo.a = muestra.a0 + glifo.x * escala;
        glifo.fin = glifo.a + glifo.ancho * escala;
        const espacio = glifo.letra === " ";
        const hueco = trozo ? glifo.a - finTinta : 0;
        if (!trozo || (!espacio && (hueco > 1.5 * muestra.em || hueco < -0.6 * muestra.em))) {
          trozo = { muestra, glifos: [], a: glifo.a, tinta: false };
          trozos.push(trozo);
          finTinta = glifo.a;
        }
        trozo.glifos.push(glifo);
        if (!espacio) {
          if (!trozo.tinta) trozo.a = glifo.a;
          trozo.tinta = true;
          finTinta = glifo.fin;
        }
        trozo.fin = trozo.tinta ? finTinta : glifo.fin;
      }
    }
    trozos.sort((p, q) => p.a - q.a || p.muestra.orden - q.muestra.orden);
    const cubos = new Map();
    const lineas = [];
    for (const trozo of trozos) {
      const s = trozo.muestra;
      const invisible = s.tr === 3 || s.tr === 7 || s.opaco === 0;
      const giro = `${invisible}:${Math.round((Math.atan2(s.dir[1], s.dir[0]) * 180) / Math.PI)}`;
      const paso = 20;
      const celda = Math.round(s.base / paso);
      let mejor = null;
      let nota = Infinity;
      for (let c = celda - 1; c <= celda + 1; c++)
        for (const linea of cubos.get(`${giro}:${c}`) || []) {
          const em = Math.max(linea.em, s.em);
          const altura = Math.abs(linea.base - s.base);
          const hueco = trozo.a - linea.fin;
          if (altura > 0.42 * Math.max(linea.alto, s.alto) || hueco > 1.5 * em || hueco < -0.3 * Math.min(linea.em, s.em)) continue;
          // Pegados y del mismo tamaño, o un índice o exponente pequeño.
          if (altura > 0.12 * linea.alto && Math.abs(hueco) > 0.4 * em && Math.abs(linea.alto - s.alto) < 0.1 * linea.alto) continue;
          const valor = Math.abs(hueco) + altura * 2;
          if (valor < nota) (nota = valor), (mejor = linea);
        }
      if (!mejor) {
        if (!trozo.tinta) continue; // Espacios sueltos: se quedan como están.
        mejor = { pagina, trozos: [], dir: s.dir, normal: s.normal, base: s.base, alto: s.alto, em: s.em, invisible };
        lineas.push(mejor);
        const clave = `${giro}:${celda}`;
        if (!cubos.has(clave)) cubos.set(clave, []);
        cubos.get(clave).push(mejor);
      }
      mejor.trozos.push(trozo);
      if (trozo.tinta) mejor.fin = Math.max(mejor.fin ?? -Infinity, trozo.fin);
      if (s.alto > mejor.alto * 1.1 && trozo.tinta) Object.assign(mejor, { alto: s.alto, em: s.em, base: s.base });
    }
    for (const linea of lineas) this.#tokens(linea);
    const utiles = lineas.filter((linea) => linea.texto.trim() || linea.motivo);
    // Lo que se ve primero, en orden de lectura; y los dobles, juntos.
    utiles.sort((p, q) => q.base - p.base || p.ini - q.ini);
    const visibles = [];
    for (const linea of utiles) {
      linea.esquinas = this.#esquinas(linea, linea.ini, linea.fin);
      linea.caja = caja(linea.esquinas);
    }
    const sinHuecos = (linea) => linea.texto.replace(/\s+/g, "");
    for (const linea of utiles) {
      if (linea.gemeloDe) continue;
      linea.gemelos = [];
      for (const otra of utiles) {
        if (otra === linea || otra.gemeloDe || otra.gemelos?.length) continue;
        const cruce = cruzar(linea.caja, otra.caja);
        const area = Math.max(0, cruce[2] - cruce[0]) * Math.max(0, cruce[3] - cruce[1]);
        if (!area) continue;
        const suya = (c) => (c[2] - c[0]) * (c[3] - c[1]);
        const parecida = area > 0.55 * Math.min(suya(linea.caja), suya(otra.caja)) && Math.abs(linea.base - otra.base) < 0.35 * linea.alto && linea.dir[0] * otra.dir[0] + linea.dir[1] * otra.dir[1] > 0.99;
        if (!parecida) continue;
        if (sinHuecos(linea) === sinHuecos(otra) && linea.texto) {
          // Negrita fingida, sombra o texto reconocido encima: se cambian a la vez.
          const [visible, tapada] = linea.invisible && !otra.invisible ? [otra, linea] : [linea, otra];
          if (visible !== linea) continue;
          tapada.gemeloDe = visible;
          visible.gemelos.push(tapada);
        } else if (linea.invisible !== otra.invisible) (linea.invisible ? otra : linea).motivo ||= "doble";
      }
    }
    const paginaArea = (pagina.caja[2] - pagina.caja[0]) * (pagina.caja[3] - pagina.caja[1]);
    let tapadas = 0;
    for (const linea of utiles) {
      if (linea.invisible || linea.gemeloDe) continue;
      const orden = Math.max(...linea.trozos.map((t) => t.muestra.orden));
      const [cx, cy] = [(linea.caja[0] + linea.caja[2]) / 2, (linea.caja[1] + linea.caja[3]) / 2];
      if (pagina.imagenes.some((i) => !i.transparente && i.orden > orden && cx > i.caja[0] && cx < i.caja[2] && cy > i.caja[1] && cy < i.caja[3])) (linea.motivo = "imagen"), tapadas++;
      // Fuera de la página o de su recorte: no se ve, así que no se ofrece.
      const visible = linea.muestras.map((s) => s.clip).reduce((c, otro) => [Math.min(c[0], otro[0]), Math.min(c[1], otro[1]), Math.max(c[2], otro[2]), Math.max(c[3], otro[3])], [Infinity, Infinity, -Infinity, -Infinity]);
      if (cx < visible[0] || cx > visible[2] || cy < visible[1] || cy > visible[3]) continue;
      linea.id = visibles.length;
      visibles.push(linea);
    }
    pagina.lineas = visibles;
    pagina.todas = utiles;
    const escaneo = pagina.imagenes.some((i) => (i.caja[2] - i.caja[0]) * (i.caja[3] - i.caja[1]) > 0.6 * paginaArea);
    const invisibles = utiles.some((linea) => linea.invisible);
    const claras = visibles.length - tapadas;
    if (escaneo && (!claras || (invisibles && claras < 3))) pagina.motivo = "escaneada";
    else if (!visibles.length) pagina.motivo = "sin-texto";
  }
  #tokens(linea) {
    const glifos = linea.trozos.flatMap((t) => t.glifos);
    let ultimo = glifos.length;
    while (ultimo && glifos[ultimo - 1].letra === " ") ultimo--;
    let primero = 0;
    while (primero < ultimo && glifos[primero].letra === " ") primero++;
    const suyos = glifos.slice(primero, ultimo);
    const huecos = suyos.slice(1).map((g, i) => (g.a - suyos[i].fin) / g.muestra.em);
    const umbral = 0.17 + Math.max(0, Math.min(0.6, mediana(huecos) ?? 0));
    linea.tokens = [];
    suyos.forEach((g, i) => {
      const previo = suyos[i - 1];
      if (previo && g.letra !== " " && previo.letra !== " " && huecos[i - 1] > umbral) linea.tokens.push({ hueco: true, letra: " ", a: previo.fin, fin: g.a, cerca: previo });
      linea.tokens.push({ glifo: g, letra: g.letra, a: g.a, fin: g.fin });
    });
    linea.texto = linea.tokens.map((t) => t.letra ?? "�").join("");
    linea.ini = suyos[0]?.a ?? 0;
    linea.fin = Math.max(...suyos.map((g) => g.fin), linea.ini);
    const muestras = [...new Set(suyos.map((g) => g.muestra))];
    linea.motivo =
      muestras.map((s) => s.fuente.motivo).find(Boolean) ||
      (suyos.some((g) => g.letra === null) ? "sin-letras" : "") ||
      (muestras.some((s) => s.tr >= 4 && s.tr !== 7) ? "recorte" : "") ||
      (muestras.some((s) => s.reflejada) ? "reflejado" : "") ||
      (muestras.some((s) => s.fnombre === null || s.actual.some((a) => a.actual === "recurso")) ? "recurso" : "") ||
      (/[֐-ࣿऀ-෿฀-໿က-႟ក-៿יִ-﷿ﹰ-ﻼ]/.test(linea.texto) ? "escritura" : "");
    linea.fuentes = [...new Set(muestras.map((s) => s.fuente))];
    linea.muestras = muestras;
    linea.compartida = muestras.some((s) => s.nodo.nivel > 0);
  }
  #esquinas(linea, ini, fin, abajo = 0.24, arriba = 0.82) {
    const { dir, normal, base, alto } = linea;
    const en = (a, p) => [a * dir[0] + p * normal[0], a * dir[1] + p * normal[1]];
    return [en(ini, base - abajo * alto), en(fin, base - abajo * alto), en(fin, base + arriba * alto), en(ini, base + arriba * alto)];
  }

  // ---- Sitio libre alrededor de una línea ----
  // `ocupado(linea)` devuelve [ini, fin] de una línea ya corregida, o null.
  #limites(linea, ocupado = () => null) {
    const { dir, normal, base, alto, em, pagina } = linea;
    const proyectar = (px, py) => [px * dir[0] + py * dir[1], px * normal[0] + py * normal[1]];
    const [bajo, altoTexto] = [base - 0.05 * alto, base + 0.55 * alto];
    let der = Infinity,
      izq = -Infinity;
    const medio = (linea.ini + linea.fin) / 2;
    // Hasta el borde de la página o del recorte, siguiendo la dirección del texto.
    const borde = (c) => {
      const [ox, oy] = [medio * dir[0] + base * normal[0], medio * dir[1] + base * normal[1]];
      let [max, min] = [Infinity, -Infinity];
      for (const [o, d, a, b] of [[ox, dir[0], c[0], c[2]], [oy, dir[1], c[1], c[3]]]) {
        if (Math.abs(d) < 1e-6) continue;
        const [t1, t2] = [(a - o) / d, (b - o) / d];
        max = Math.min(max, Math.max(t1, t2));
        min = Math.max(min, Math.min(t1, t2));
      }
      return [medio + min, medio + max];
    };
    const [pIni, pFin] = borde(pagina.caja);
    const paralelas = pagina.todas.filter((o) => o.dir[0] * dir[0] + o.dir[1] * dir[1] > 0.999);
    const margen = Math.max(0, Math.min(...paralelas.map((o) => o.ini)) - pIni);
    der = Math.min(der, Math.max(pFin - margen, pFin - (pFin - pIni) * 0.2));
    izq = Math.max(izq, pIni + margen);
    let dentro = null;
    for (const otra of pagina.todas) {
      if (otra === linea || otra.gemeloDe === linea || otra.invisible) continue;
      const ahora = ocupado(otra);
      const puntos = (ahora ? this.#esquinas(otra, ...ahora) : otra.esquinas).map(([px, py]) => proyectar(px, py));
      const [a1, p1, a2, p2] = caja(puntos);
      if (p2 < bajo + 0.1 * alto || p1 > altoTexto - 0.1 * alto) continue;
      if (a1 >= linea.fin - 0.2 * em) der = Math.min(der, a1 - 0.25 * em);
      else if (a2 <= linea.ini + 0.2 * em) izq = Math.max(izq, a2 + 0.25 * em);
      else dentro = Math.min(dentro ?? Infinity, a1);
    }
    for (const [x1, y1, x2, y2] of pagina.trazos) {
      const [a1, p1] = proyectar(x1, y1);
      const [a2, p2] = proyectar(x2, y2);
      if (Math.max(p1, p2) < bajo || Math.min(p1, p2) > altoTexto || Math.abs(a1 - a2) > Math.abs(p1 - p2)) continue;
      const a = (a1 + a2) / 2;
      if (a > linea.fin - 0.05 * em) der = Math.min(der, a - 0.1 * em);
      else if (a < linea.ini + 0.05 * em) izq = Math.max(izq, a + 0.1 * em);
    }
    for (const s of linea.muestras) {
      const [cIni, cFin] = borde(s.clip);
      der = Math.min(der, cFin);
      izq = Math.max(izq, cIni);
    }
    return { der: Math.max(der, linea.fin), izq: Math.min(izq, linea.ini), dentro };
  }
  // Izquierda, derecha o centro, según con qué se alinean las líneas vecinas.
  #alineacion(linea) {
    const cerca = linea.pagina.todas
      .filter((o) => o !== linea && !o.gemeloDe && !o.invisible && o.dir[0] * linea.dir[0] + o.dir[1] * linea.dir[1] > 0.999 && Math.abs(o.base - linea.base) > 0.3 * linea.alto && Math.abs(o.base - linea.base) < 12 * linea.alto && o.ini < linea.fin && o.fin > linea.ini)
      .sort((p, q) => Math.abs(p.base - linea.base) - Math.abs(q.base - linea.base))
      .slice(0, 6);
    const tol = Math.max(0.6, 0.06 * linea.em);
    const cuenta = (f) => cerca.filter((o) => Math.abs(f(o) - f(linea)) < tol).length;
    const izq = cuenta((o) => o.ini);
    const der = cuenta((o) => o.fin);
    const centro = cuenta((o) => (o.ini + o.fin) / 2);
    if (der > izq) return "derecha";
    if (!izq && centro > der) return "centro";
    if (!izq && !der && !centro) {
      // Un título solo, centrado en la página.
      const [x0, y0, x1, y1] = linea.pagina.caja;
      const medio = ((x0 + x1) / 2) * linea.dir[0] + ((y0 + y1) / 2) * linea.dir[1];
      if (Math.abs((linea.ini + linea.fin) / 2 - medio) < tol) return "centro";
    }
    return "izquierda";
  }

  // ---- Preparar un cambio ----
  // Devuelve cómo quedaría la línea: si cabe, a qué tamaño, con qué fuentes y
  // qué hay que avisar. No toca el PDF.
  preparar(numero, id, textoNuevo, { escala = 1, ocupado } = {}) {
    const linea = this.analizar(numero).lineas[id];
    if (!linea) throw new CorreccionError("linea", "Esa línea ya no existe.");
    if (linea.motivo) throw new CorreccionError(linea.motivo, MOTIVOS[linea.motivo] || "Esta línea no se puede corregir.");
    const texto = String(textoNuevo).normalize("NFC").replace(/[\s ]+/g, " ").trim();
    const plan = this.#maquetar(linea, texto, escala);
    if (plan.imposibles.length) return { ...plan, linea, texto, cabe: false };
    const alineacion = this.#alineacion(linea);
    const { izq, der, dentro } = this.#limites(linea, ocupado);
    const disponible = alineacion === "izquierda" ? der - linea.ini : alineacion === "derecha" ? linea.fin - izq : 2 * Math.min(der - (linea.ini + linea.fin) / 2, (linea.ini + linea.fin) / 2 - izq);
    const tolerancia = 0.02 * linea.em;
    const natural = plan.ancho / escala;
    const cabe = plan.ancho <= disponible + tolerancia;
    const ini = alineacion === "izquierda" ? linea.ini : alineacion === "derecha" ? linea.fin - plan.ancho : (linea.ini + linea.fin - plan.ancho) / 2;
    const cambiaAncho = Math.abs(plan.ancho - (linea.fin - linea.ini)) > 0.02 * linea.em;
    const avisos = [];
    // Hay otra pieza en medio (un exponente, una fracción): solo se puede
    // cambiar lo que no obligue a moverla.
    if (dentro !== null && plan.tokens.some((t) => t.glifo && t.glifo.a > dentro && Math.abs(ini + t.a - t.glifo.a) > 0.05 * linea.em)) throw new CorreccionError("mezclada", "En medio de esta línea hay otra pieza (un exponente, una fracción…) que quedaría descolocada. Prueba con un texto que ocupe lo mismo.");
    if (cambiaAncho && this.#subrayada(linea)) avisos.push({ tipo: "subrayado", texto: "La raya de debajo es un dibujo aparte y se quedará con su largo de antes." });
    return { ...plan, linea, texto, alineacion, ini, fin: ini + plan.ancho, cabe, sobra: Math.max(0, plan.ancho - disponible), escala, escalaJusta: cabe ? 1 : Math.floor((disponible / natural) * 1000) / 1000, avisos };
  }
  #subrayada(linea) {
    const { dir, normal, base, alto } = linea;
    return linea.pagina.trazos.some(([x1, y1, x2, y2]) => {
      const [a1, a2] = [x1 * dir[0] + y1 * dir[1], x2 * dir[0] + y2 * dir[1]].sort((p, q) => p - q);
      const p = x1 * normal[0] + y1 * normal[1];
      const q = x2 * normal[0] + y2 * normal[1];
      return Math.abs(p - q) < 0.02 * alto && p < base - 0.02 * alto && p > base - 0.28 * alto && a1 > linea.ini - 0.5 * alto && a2 < linea.fin + 0.5 * alto && a2 - a1 > 0.5 * alto;
    });
  }

  #maquetar(linea, texto, escala) {
    const viejo = [];
    linea.tokens.forEach((token, t) => Array.from(token.letra).forEach((letra, i) => viejo.push({ letra, t, i })));
    const nuevo = Array.from(texto);
    const pareja = emparejar(viejo.map((v) => v.letra), nuevo);
    // Una ligadura solo se conserva entera.
    const cuenta = new Map();
    pareja.forEach((v) => v >= 0 && cuenta.set(viejo[v].t, (cuenta.get(viejo[v].t) || 0) + 1));
    const seguido = (v, k) => {
      const largo = Array.from(linea.tokens[viejo[v].t].letra).length;
      if (cuenta.get(viejo[v].t) !== largo) return false;
      const primero = k - viejo[v].i;
      for (let j = 0; j < largo; j++) if (pareja[primero + j] !== v - viejo[v].i + j) return false;
      return true;
    };
    const conservado = pareja.map((v, k) => (v >= 0 && seguido(v, k) ? viejo[v] : null));
    const estilos = nuevo.map((_, k) => this.#estilo(linea, viejo, pareja, k));
    // Letras que la fuente no trae: se cambia la palabra entera, para no
    // mezclar dos letras distintas dentro de una misma palabra.
    const sustituidas = [];
    const imposibles = new Set();
    const como = nuevo.map((letra, k) => (conservado[k] ? null : this.#escribirCon(estilos[k].glifo.muestra.fuente, letra)));
    for (let ini = 0; ini < nuevo.length; ini++) {
      if (nuevo[ini] === " ") continue;
      let fin = ini;
      while (fin < nuevo.length && nuevo[fin] !== " ") fin++;
      const faltan = [];
      for (let k = ini; k < fin; k++) if (!conservado[k] && (!como[k] || como[k].fuente.anadida)) faltan.push(nuevo[k]);
      if (faltan.length) {
        const original = estilos[ini].glifo.muestra.fuente;
        for (let k = ini; k < fin; k++) {
          const fuente = this.anadida(estilos[k].glifo.muestra.fuente.parecida());
          const codigo = fuente.codigoPara(nuevo[k]);
          if (codigo === null) imposibles.add(nuevo[k]);
          como[k] = { fuente, codigo };
          conservado[k] = null;
        }
        const fuente = como[ini].fuente.base;
        // Misma familia estándar con otra codificación: se ve igual.
        if (original.estandar !== fuente) sustituidas.push({ palabra: nuevo.slice(ini, fin).join(""), faltan: [...new Set(faltan)], original: original.base || "sin nombre", fuente });
      }
      ini = fin;
    }
    if (imposibles.size) return { imposibles: [...imposibles], sustituidas, tokens: [], ancho: 0 };

    // Posición de cada letra, contando desde el principio de la línea.
    const espacios = linea.tokens.map((t, i) => (t.letra === " " && linea.tokens[i + 1] ? linea.tokens[i + 1].a - t.a : 0)).filter((a) => a > 0);
    const anchoEspacio = mediana(espacios);
    const tokens = [];
    let a = 0;
    let finTinta = 0;
    let anterior = null; // índice del token antiguo conservado justo antes
    for (let k = 0; k < nuevo.length; k++) {
      const viejoToken = conservado[k];
      if (viejoToken) {
        if (viejoToken.i > 0) continue; // resto de una ligadura
        const token = linea.tokens[viejoToken.t];
        if (anterior !== null && viejoToken.t === anterior + 1) a = tokens.at(-1).a + (token.a - linea.tokens[anterior].a) * escala;
        const siguiente = linea.tokens[viejoToken.t + 1];
        const muestra = token.glifo?.muestra;
        tokens.push({ ...token, a, viejo: token });
        if (token.glifo) finTinta = a + token.glifo.ancho * muestra.escala * escala;
        a += (token.hueco ? token.fin - token.a : token.letra === " " && siguiente ? siguiente.a - token.a : token.glifo.avance * muestra.escala) * escala;
        anterior = viejoToken.t;
      } else {
        const { glifo, lado } = estilos[k];
        const { muestra } = glifo;
        if (nuevo[k] === " ") {
          const avance = (anchoEspacio ?? 0.27 * muestra.em) * escala;
          const uno = como[k] && !como[k].fuente.anadida ? como[k] : null;
          tokens.push(uno ? { letra: " ", a, junto: glifo, lado, ...uno } : { letra: " ", a, hueco: true });
          a += avance;
        } else {
          const { fuente, codigo } = como[k];
          const ancho = (fuente.ancho(codigo) / 1000) * muestra.fs * muestra.th * muestra.escala * escala;
          tokens.push({ letra: nuevo[k], a, junto: glifo, lado, fuente, codigo });
          finTinta = a + ancho;
          a += ancho + muestra.tc * muestra.th * muestra.escala * escala;
        }
        anterior = null;
      }
    }
    return { tokens, ancho: finTinta, sustituidas, imposibles: [] };
  }
  // De qué letra antigua copia el estilo una nueva, y en qué lado va.
  #estilo(linea, viejo, pareja, k) {
    let antes = k - 1;
    while (antes >= 0 && pareja[antes] < 0) antes--;
    let despues = k;
    while (despues < pareja.length && pareja[despues] < 0) despues++;
    const desde = antes >= 0 ? pareja[antes] + 1 : 0;
    const hasta = despues < pareja.length ? pareja[despues] : viejo.length;
    const glifoEn = (v) => linea.tokens[viejo[v]?.t]?.glifo;
    for (let v = desde; v < hasta; v++) if (glifoEn(v) && viejo[v].letra !== " ") return { glifo: glifoEn(v), lado: "en" };
    const normal = (g) => g && Math.abs(g.muestra.base - linea.base) < 0.05 * linea.alto;
    let previo = null;
    for (let v = desde - 1; v >= 0 && !previo; v--) previo = glifoEn(v);
    let siguiente = null;
    for (let v = hasta; v < viejo.length && !siguiente; v++) siguiente = glifoEn(v);
    if (previo && (normal(previo) || !normal(siguiente))) return { glifo: previo, lado: "despues" };
    return siguiente ? { glifo: siguiente, lado: "antes" } : { glifo: previo, lado: "despues" };
  }
  #escribirCon(fuente, letra) {
    for (const f of [fuente, ...(fuente.codigoPara(letra) === null ? this.#hermanas(fuente) : [])]) {
      const codigo = f.codigoPara(letra);
      if (codigo !== null) return { fuente: f, codigo };
    }
    const otra = this.anadida(fuente.parecida());
    const codigo = otra.codigoPara(letra);
    return codigo === null ? null : { fuente: otra, codigo };
  }
  anadida(nombre) {
    if (!this.anadidas.has(nombre)) this.anadidas.set(nombre, new FuenteAnadida(this, nombre));
    return this.anadidas.get(nombre);
  }

  // ---- Escribir ----
  // `cambios`: [{ id, texto, escala }] de una página. Deja en `hoja` (la página
  // de `doc`, que puede ser otra copia del mismo archivo) el contenido nuevo.
  #escribirPagina(numero, cambios) {
    const pagina = this.analizar(numero);
    const planes = new Map();
    const ocupado = (linea) => planes.get(linea.id) || null;
    const porMuestra = new Map();
    for (const { id, texto, escala = 1 } of cambios) {
      const plan = this.preparar(numero, id, texto, { escala, ocupado: (o) => (o.id !== undefined ? ocupado(o) : null) });
      if (plan.imposibles.length) throw new CorreccionError("letras", `No hay ninguna fuente para escribir: ${plan.imposibles.join(" ")}`);
      planes.set(id, [plan.ini, plan.fin]);
      this.#repartir(plan, porMuestra);
      for (const gemelo of plan.linea.gemelos) {
        const suyo = this.#maquetar(gemelo, plan.texto, escala);
        if (suyo.imposibles.length) throw new CorreccionError("letras", "Este texto está escrito dos veces y una de las copias no se puede cambiar.");
        this.#repartir({ ...suyo, linea: gemelo, escala, ini: plan.ini + gemelo.ini - plan.linea.ini }, porMuestra);
      }
    }
    const nodos = new Map();
    const nodoDe = (nodo) => {
      if (!nodos.has(nodo)) nodos.set(nodo, { cambios: [], fuentes: new Map(), hijos: [] });
      return nodos.get(nodo);
    };
    const mcids = new Set();
    for (const [muestra, orden] of porMuestra) {
      const { nodo } = muestra;
      const datos = nodoDe(nodo);
      const { ini, fin } = nodo.ops[muestra.op];
      datos.cambios.push({ ini, fin, texto: this.#emitir(muestra, orden, datos) });
      for (let actual = nodo; actual.padre; actual = actual.padre) {
        const padre = nodoDe(actual.padre);
        if (!padre.hijos.includes(actual)) padre.hijos.push(actual);
      }
      if (muestra.mcid !== undefined) mcids.add(muestra.mcid);
      // El texto alternativo guardado junto a las letras diría lo antiguo.
      for (const marca of muestra.actual) {
        const suyo = nodoDe(marca.nodo);
        const { args } = marca.nodo.ops[marca.op];
        const { ini: desde, fin: hasta } = args.at(-1);
        if (suyo.cambios.some((c) => c.ini === desde)) continue;
        const mcid = args.at(-1).d.get("/MCID");
        suyo.cambios.push({ ini: desde, fin: hasta, texto: typeof mcid === "number" ? `<</MCID ${mcid}>>` : "<<>>" });
      }
    }
    return { nodos, mcids, raiz: pagina.raiz, planes };
  }
  // Apunta en cada operador de texto qué letras se quedan, se mueven o entran.
  #repartir(plan, porMuestra) {
    const { linea, escala } = plan;
    const orden = (muestra) => {
      if (!porMuestra.has(muestra)) porMuestra.set(muestra, { fuera: new Set(), mueve: new Map(), antes: new Map(), en: new Map(), despues: new Map(), escala });
      return porMuestra.get(muestra);
    };
    for (const token of linea.tokens) if (token.glifo) orden(token.glifo.muestra).fuera.add(token.glifo.i);
    for (const token of plan.tokens) {
      const a = plan.ini + token.a;
      if (token.glifo) {
        const suyo = orden(token.glifo.muestra);
        suyo.fuera.delete(token.glifo.i);
        suyo.mueve.set(token.glifo.i, { a, escala });
      } else if (token.junto) {
        const suyo = orden(token.junto.muestra)[token.lado];
        if (!suyo.has(token.junto.i)) suyo.set(token.junto.i, []);
        suyo.get(token.junto.i).push({ a, escala, fuente: token.fuente, codigo: token.codigo });
      }
    }
  }
  #emitir(muestra, orden, datos) {
    const { fs, th, tc, tw, fuente, fnombre, nodo } = muestra;
    const { op, args } = nodo.ops[muestra.op];
    const piezas = [];
    const poner = (dato) => {
      const suya = dato.fuente && dato.fuente !== fuente ? dato.fuente : fuente;
      const tam = fs * dato.escala;
      const avance = (suya.ancho(dato.codigo) / 1000) * tam * th + (tc + (suya.bytesPorCodigo === 1 && dato.codigo === 32 ? tw : 0)) * th;
      piezas.push({ x: (dato.a - muestra.a0) / muestra.escala, tam, avance, hex: suya.escribir(dato.codigo), nombre: suya === fuente ? fnombre : this.#nombreDeRecurso(nodo, datos, suya) });
    };
    for (const g of muestra.glifos) {
      for (const dato of orden.antes.get(g.i) || []) poner(dato);
      if (orden.mueve.has(g.i)) poner({ codigo: g.codigo, ...orden.mueve.get(g.i) });
      else if (!orden.fuera.has(g.i)) poner({ codigo: g.codigo, a: muestra.a0 + g.x * muestra.escala, escala: 1 });
      for (const dato of orden.en.get(g.i) || []) poner(dato);
      for (const dato of orden.despues.get(g.i) || []) poner(dato);
    }
    let salida = op === "'" ? "T*\n" : op === '"' ? `${cifra(args.at(-3))} Tw ${cifra(args.at(-2))} Tc T*\n` : "";
    let nombre = fnombre,
      tam = fs,
      x = 0,
      lista = "",
      abierta = "";
    const cerrarTexto = () => {
      if (abierta) lista += `<${abierta}>`;
      abierta = "";
    };
    const soltar = () => {
      cerrarTexto();
      if (lista) salida += `[${lista}] TJ\n`;
      lista = "";
    };
    const mover = (destino) => {
      const n = ((x - destino) * 1000) / (tam * th);
      if (Math.abs(n) < 0.002) return;
      const texto = cifra(n);
      cerrarTexto();
      lista += `${texto} `;
      x -= (Number(texto) / 1000) * tam * th;
    };
    const cambiar = (otro, otroTam) => {
      if (otro === nombre && Math.abs(otroTam - tam) < 1e-6) return;
      soltar();
      salida += `${otro} ${cifra(otroTam)} Tf\n`;
      nombre = otro;
      tam = otroTam;
    };
    for (const pieza of piezas) {
      cambiar(pieza.nombre, pieza.tam);
      mover(pieza.x);
      abierta += pieza.hex;
      x += pieza.avance;
    }
    // Se vuelve a la fuente de antes y al punto exacto donde acababa el
    // operador original: lo siguiente no se entera del cambio.
    cambiar(fnombre, fs);
    mover(muestra.largo);
    soltar();
    return salida.trimEnd();
  }
  #nombreDeRecurso(nodo, datos, fuente) {
    if (!datos.fuentes.has(fuente)) {
      const usados = this.#mirar(nodo.recursos, "Font");
      let i = datos.fuentes.size + 1;
      while (usados instanceof this.lib.PDFDict && usados.has(this.n(`PRc${i}`))) i++;
      while ([...datos.fuentes.values()].includes(`/PRc${i}`)) i++;
      datos.fuentes.set(fuente, `/PRc${i}`);
    }
    return datos.fuentes.get(fuente);
  }
  // Crea los objetos nuevos y devuelve { contenido, recursos }.
  #montar(nodo, nodos, formasViejas) {
    const { lib } = this;
    const { context } = this.doc;
    const datos = nodos.get(nodo);
    const cambios = [...datos.cambios];
    let { recursos } = nodo;
    const copiar = (dict) => {
      const nuevo = context.obj({});
      if (dict instanceof lib.PDFDict) for (const [clave, valor] of dict.entries()) nuevo.set(clave, valor);
      return nuevo;
    };
    if (datos.fuentes.size || datos.hijos.length) recursos = copiar(recursos);
    if (datos.fuentes.size) {
      const fuentes = copiar(this.#mirar(recursos, "Font"));
      for (const [fuente, nombre] of datos.fuentes) {
        if (fuente.anadida) fuente.ref ||= context.register(context.obj({ Type: "Font", Subtype: "Type1", BaseFont: fuente.base, Encoding: "WinAnsiEncoding" }));
        fuentes.set(this.n(nombre.slice(1)), fuente.ref || fuente.dict);
      }
      recursos.set(this.n("Font"), fuentes);
    }
    if (datos.hijos.length) {
      const objetos = copiar(this.#mirar(recursos, "XObject"));
      const quedan = new Map(nodo.usos);
      let i = 1;
      for (const hijo of datos.hijos) {
        const { contenido, recursos: suyos } = this.#montar(hijo, nodos, formasViejas);
        const dict = {};
        const forma = context.flateStream(contenido, dict);
        for (const [clave, valor] of hijo.objeto.dict.entries()) if (!["/Length", "/Filter", "/DecodeParms", "/PieceInfo", "/Metadata"].includes(clave.asString())) forma.dict.set(clave, valor);
        forma.dict.set(this.n("Resources"), suyos);
        while (objetos.has(this.n(`PRx${i}`))) i++;
        const nombre = `PRx${i}`;
        objetos.set(this.n(nombre), context.register(forma));
        const { ini, fin } = nodo.ops[hijo.enOp];
        cambios.push({ ini, fin, texto: `/${nombre} Do` });
        quedan.set(hijo.nombre, quedan.get(hijo.nombre) - 1);
        if (hijo.ref) formasViejas.add(hijo.ref);
      }
      for (const [nombre, veces] of quedan) if (!veces) objetos.delete(lib.PDFName.of(nombre.slice(1)));
      recursos.set(this.n("XObject"), objetos);
    }
    cambios.sort((p, q) => p.ini - q.ini);
    const partes = [];
    let p = 0;
    for (const { ini, fin, texto } of cambios) {
      partes.push(nodo.bytes.subarray(p, ini), aBytes(` ${texto} `));
      p = fin;
    }
    partes.push(nodo.bytes.subarray(p));
    return { contenido: unir(partes), recursos };
  }

  // Página corregida suelta, para enseñarla antes de guardar.
  async vistaPrevia(numero, cambios) {
    const { lib } = this;
    const escrito = this.#escribirPagina(numero, cambios);
    const { contenido, recursos } = this.#montar(escrito.raiz, escrito.nodos.size ? escrito.nodos : new Map([[escrito.raiz, { cambios: [], fuentes: new Map(), hijos: [] }]]), new Set());
    const { context } = this.doc;
    const destino = await lib.PDFDocument.create({ updateMetadata: false });
    const copiador = lib.PDFObjectCopier.for(context, destino.context);
    const [x0, y0, x1, y1] = this.analizar(numero).caja;
    const hoja = destino.addPage([x1 - x0, y1 - y0]);
    hoja.node.set(this.n("MediaBox"), destino.context.obj([x0, y0, x1, y1]));
    hoja.node.set(this.n("Resources"), copiador.copy(recursos));
    const grupo = this.#mirar(this.paginas[numero - 1].node, "Group");
    if (grupo instanceof lib.PDFDict) hoja.node.set(this.n("Group"), copiador.copy(grupo));
    // Las capas apagadas también lo están en la vista previa.
    const capas = this.#mirar(this.doc.catalog, "OCProperties");
    if (capas) destino.catalog.set(this.n("OCProperties"), copiador.copy(capas));
    hoja.node.set(this.n("Contents"), destino.context.register(destino.context.flateStream(contenido)));
    return { bytes: await destino.save({ useObjectStreams: false, objectsPerTick: Infinity }), planes: escrito.planes };
  }

  // PDF completo con todas las correcciones: { pagina: [{ id, texto, escala }] }.
  // Se hace sobre una copia recién leída: esta sesión sigue sirviendo.
  async guardar(porPagina) {
    const copia = await abrirCorreccion(this.lib, this.bytes);
    return copia.#guardarAqui(porPagina);
  }
  async #guardarAqui(porPagina) {
    const { lib, doc } = this;
    const formasViejas = new Set();
    const palabras = new Set();
    const mcids = new Map();
    const restos = [];
    for (const [numero, cambios] of Object.entries(porPagina)) {
      if (!cambios.length) continue;
      const pagina = this.analizar(Number(numero));
      for (const { id, texto } of cambios) {
        const nuevas = new Set(texto.split(/\s+/));
        for (const palabra of pagina.lineas[id].texto.split(/\s+/)) if (palabra.length > 3 && !nuevas.has(palabra)) palabras.add(palabra);
      }
      const escrito = this.#escribirPagina(Number(numero), cambios);
      const { contenido, recursos } = this.#montar(escrito.raiz, escrito.nodos, formasViejas);
      pagina.hoja.set(this.n("Contents"), doc.context.register(doc.context.flateStream(contenido)));
      pagina.hoja.set(this.n("Resources"), recursos);
      // Miniatura y datos privados del programa original: guardan lo antiguo.
      for (const clave of ["Thumb", "PieceInfo"]) pagina.hoja.delete(this.n(clave));
      if (escrito.mcids.size) mcids.set(pagina.hoja, escrito.mcids);
    }
    doc.catalog.delete(this.n("PieceInfo"));
    this.#limpiarEstructura(mcids, palabras);
    if (this.firmado) this.#quitarFirmas();
    this.#limpiarSueltos();
    let repetida = false;
    for (const ref of formasViejas) if (doc.context.lookup(ref)) repetida = this.#formaEnUso(ref) || repetida;
    this.#limpiarSueltos();
    if (this.#quedaEnTextos(palabras)) restos.push("en las propiedades, el índice o las notas del PDF");
    if (this.adjuntos) restos.push("en los archivos adjuntos del PDF, que no se han tocado");
    return { bytes: await doc.save({ updateFieldAppearances: false, addDefaultPage: false, objectsPerTick: Infinity }), restos, repetida };
  }
  // Etiquetas de accesibilidad: el texto alternativo de lo corregido se quita.
  #limpiarEstructura(mcids, palabras) {
    const { lib, doc } = this;
    const raiz = this.#mirar(doc.catalog, "StructTreeRoot");
    if (!mcids.size || !(raiz instanceof lib.PDFDict)) return;
    const vistos = new Set();
    const limpiar = (elemento) => {
      elemento.delete(this.n("ActualText"));
      for (const clave of ["Alt", "E", "T"]) {
        const dato = this.#mirar(elemento, clave);
        const texto = dato?.decodeText?.() || "";
        if ([...palabras].some((palabra) => texto.includes(palabra))) elemento.delete(this.n(clave));
      }
    };
    const mirar = (elemento, hoja) => {
      if (vistos.has(elemento)) return false;
      vistos.add(elemento);
      const suya = this.#mirar(elemento, "Pg") || hoja;
      const hijos = this.#mirar(elemento, "K");
      let toca = false;
      const uno = (hijo) => {
        if (NUM(hijo) !== null) toca = Boolean(mcids.get(suya)?.has(NUM(hijo))) || toca;
        else if (hijo instanceof lib.PDFDict) {
          if (NOMBRE(this.#mirar(hijo, "Type")) === "MCR") toca = Boolean(mcids.get(this.#mirar(hijo, "Pg") || suya)?.has(NUM(this.#mirar(hijo, "MCID")))) || toca;
          else if (NOMBRE(this.#mirar(hijo, "Type")) !== "OBJR") toca = mirar(hijo, suya) || toca;
        }
      };
      if (hijos instanceof lib.PDFArray) for (let i = 0; i < hijos.size(); i++) uno(hijos.lookup(i));
      else if (hijos) uno(hijos);
      if (toca) limpiar(elemento);
      return toca;
    };
    mirar(raiz, null);
  }
  #quitarFirmas() {
    const { lib, doc } = this;
    // Sin firma no puede quedar tampoco el sello: diría que lo está.
    for (const campo of this.#firmas()) {
      campo.delete(this.n("V"));
      const hijos = this.#mirar(campo, "Kids");
      const vistas = [campo, ...(hijos instanceof lib.PDFArray ? hijos.asArray().map((_, i) => hijos.lookup(i)) : [])];
      for (const vista of vistas) {
        if (!(vista instanceof lib.PDFDict)) continue;
        vista.delete(this.n("AP"));
        vista.set(this.n("F"), lib.PDFNumber.of(2)); // Oculto: algunos lectores pintan «Firmar aquí».
      }
    }
    for (const clave of ["Perms", "DSS"]) doc.catalog.delete(this.n(clave));
    this.#mirar(doc.catalog, "AcroForm")?.delete(this.n("SigFlags"));
  }
  // pdf-lib guarda también lo que ya no usa nadie: el contenido antiguo y las
  // versiones anteriores del archivo seguirían dentro.
  #limpiarSueltos() {
    const { lib, doc } = this;
    const { context } = doc;
    const vivos = new Set();
    const pendientes = [context.trailerInfo.Root, context.trailerInfo.Info, context.trailerInfo.ID];
    while (pendientes.length) {
      const objeto = pendientes.pop();
      if (objeto instanceof lib.PDFRef) {
        if (vivos.has(objeto)) continue;
        vivos.add(objeto);
        pendientes.push(context.lookup(objeto));
      } else if (objeto instanceof lib.PDFArray) for (const dato of objeto.asArray()) pendientes.push(dato);
      else if (objeto instanceof lib.PDFDict) for (const [, dato] of objeto.entries()) pendientes.push(dato);
      else if (objeto instanceof lib.PDFStream) pendientes.push(objeto.dict);
    }
    for (const [ref] of context.enumerateIndirectObjects()) if (!vivos.has(ref)) context.delete(ref);
  }
  // Una forma (cabecera, sello…) que otras páginas siguen dibujando se queda. Si
  // solo está apuntada en una lista de recursos común y nadie la dibuja, se quita.
  #formaEnUso(ref) {
    const { lib, doc } = this;
    const listas = new Map();
    const mirarDueno = (dueno, recursos, bytes) => {
      const objetos = this.#mirar(recursos, "XObject");
      if (!(objetos instanceof lib.PDFDict)) return;
      for (const [clave, valor] of objetos.entries()) {
        if (valor !== ref) continue;
        if (!listas.has(objetos)) listas.set(objetos, { claves: new Set(), usada: false });
        const datos = listas.get(objetos);
        datos.claves.add(clave);
        datos.usada ||= leerOperadores(bytes()).some((o) => o.op === "Do" && o.args.at(-1)?.n === clave.asString());
      }
    };
    for (const pagina of doc.getPages()) mirarDueno(pagina, pagina.node.Resources?.(), () => this.#contenido(pagina.node));
    for (const [, objeto] of doc.context.enumerateIndirectObjects()) if (objeto instanceof lib.PDFStream && NOMBRE(this.#mirar(objeto.dict, "Subtype")) === "Form") mirarDueno(objeto, this.#mirar(objeto.dict, "Resources"), () => this.decodificar(objeto));
    let usada = false;
    for (const [objetos, datos] of listas) {
      if (datos.usada) usada = true;
      else for (const clave of datos.claves) objetos.delete(clave);
    }
    return usada;
  }
  // ¿Sigue lo antiguo en textos que no son de la página (título, índice, notas)?
  #quedaEnTextos(palabras) {
    if (!palabras.size) return false;
    const { lib, doc } = this;
    const lista = [...palabras];
    const contiene = (texto) => lista.some((palabra) => texto.includes(palabra));
    const mirar = (objeto, nivel = 0) => {
      if (objeto instanceof lib.PDFString || objeto instanceof lib.PDFHexString) {
        try {
          return contiene(objeto.decodeText());
        } catch {
          return false;
        }
      }
      if (nivel > 12) return false;
      if (objeto instanceof lib.PDFArray) return objeto.asArray().some((dato) => mirar(dato, nivel + 1));
      if (objeto instanceof lib.PDFDict) return objeto.entries().some(([, dato]) => mirar(dato, nivel + 1));
      if (objeto instanceof lib.PDFRawStream && NOMBRE(this.#mirar(objeto.dict, "Type")) === "Metadata") {
        try {
          return contiene(new TextDecoder().decode(this.decodificar(objeto)));
        } catch {}
      }
      return false;
    };
    return doc.context.enumerateIndirectObjects().some(([, objeto]) => mirar(objeto));
  }
}

const cifra = (n) => String(Math.round((n || 0) * 1e5) / 1e5).replace(/^(-?\d+(?:\.\d+)?)e.*$/, "0");

// Letra a letra: qué letra antigua sigue siendo cada una de las nuevas (o -1).
export function emparejar(viejo, nuevo) {
  const salida = new Array(nuevo.length).fill(-1);
  let ini = 0;
  while (ini < viejo.length && ini < nuevo.length && viejo[ini] === nuevo[ini]) (salida[ini] = ini), ini++;
  let v = viejo.length,
    n = nuevo.length;
  while (v > ini && n > ini && viejo[v - 1] === nuevo[n - 1]) salida[--n] = --v;
  const filas = v - ini,
    columnas = n - ini;
  if (!filas || !columnas || filas * columnas > 4e6) return salida;
  const tabla = new Uint16Array((filas + 1) * (columnas + 1));
  const ancho = columnas + 1;
  for (let i = filas - 1; i >= 0; i--) for (let j = columnas - 1; j >= 0; j--) tabla[i * ancho + j] = viejo[ini + i] === nuevo[ini + j] ? tabla[(i + 1) * ancho + j + 1] + 1 : Math.max(tabla[(i + 1) * ancho + j], tabla[i * ancho + j + 1]);
  for (let i = 0, j = 0; i < filas && j < columnas; ) {
    if (viejo[ini + i] === nuevo[ini + j]) (salida[ini + j] = ini + i), i++, j++;
    else if (tabla[(i + 1) * ancho + j] >= tabla[i * ancho + j + 1]) i++;
    else j++;
  }
  return salida;
}

// ---- Comprobaciones con otro lector ----
// El texto de una página según pdf.js, sin huecos ni ligaduras: cada motor
// reparte los espacios a su manera.
export const sinHuecos = (texto) =>
  String(texto)
    .normalize("NFKC")
    .replace(/[\s­​-‏]+/g, "");
const veces = (texto, trozo) => (trozo ? texto.split(trozo).length - 1 : 0);

// ¿Los dos motores leen lo mismo en esta página? Con un PDF retocado o dañado
// podrían estar mirando versiones distintas de ella.
export function mismaPagina(lineas, textoLector) {
  const lector = sinHuecos(textoLector);
  const palabras = new Set();
  for (const linea of lineas) if (!linea.motivo) for (const palabra of linea.texto.split(/\s+/)) if (sinHuecos(palabra).length > 3) palabras.add(sinHuecos(palabra));
  if (palabras.size < 3) return true;
  let vistas = 0;
  for (const palabra of palabras) if (lector.includes(palabra)) vistas++;
  return vistas >= 0.6 * palabras.size;
}

// Tras corregir: lo antiguo ya no está y lo nuevo sí. `cambios` son
// [{ antes, ahora }] de una página. Devuelve lo que falla, o "".
export function comprobarTexto(cambios, textoAntes, textoDespues, lineasDespues) {
  const antes = sinHuecos(textoAntes);
  const despues = sinHuecos(textoDespues);
  const lineas = lineasDespues.map((linea) => sinHuecos(linea.texto));
  const pares = cambios.map((cambio) => ({ viejo: sinHuecos(cambio.antes), nuevo: sinHuecos(cambio.ahora) }));
  for (const { viejo, nuevo } of pares) {
    if (viejo === nuevo) continue;
    if (!despues.includes(nuevo) && !lineas.some((linea) => linea.includes(nuevo))) return `no se encuentra «${nuevo}»`;
    // Una palabra muy corta también sale dentro de otras: no dice nada.
    const habia = veces(antes, viejo);
    if (viejo.length < 4 || !habia) continue;
    const suma = (lado) => pares.reduce((total, par) => total + veces(par[lado], viejo), 0);
    if (veces(despues, viejo) > habia - suma("viejo") + suma("nuevo")) return `sigue estando «${viejo}»`;
  }
  return "";
}

// Nombre de la copia: «Informe (corregido).pdf», «Informe (corregido 2).pdf»…
export function nombreCorregido(nombre, usados = []) {
  const base =
    String(nombre || "")
      .replace(/\.pdf$/i, "")
      .replace(/ \(corregido(?: \d+)?\)$/i, "")
      .trim() || "Documento";
  const ocupados = new Set(usados.map((uno) => String(uno).toLowerCase()));
  for (let n = 1; ; n++) {
    const candidato = `${base} (corregido${n > 1 ? ` ${n}` : ""}).pdf`;
    if (!ocupados.has(candidato.toLowerCase())) return candidato;
  }
}
