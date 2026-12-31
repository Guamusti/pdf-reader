# Genera los PDF de prueba de «Corregir texto». Ya están hechos y guardados al
# lado: solo hace falta repetirlo si se cambian. Necesita fonttools y pymupdf.
#   python tests/e2e/corregir/generar.py
import io, os, zlib
from fontTools import subset
from fontTools.ttLib import TTFont

AQUI = os.path.dirname(os.path.abspath(__file__))
FUENTES = os.path.join(AQUI, "..", "node_modules", "pdfjs-dist", "standard_fonts")


class Pdf:
    def __init__(self):
        self.obj = []

    def add(self, cuerpo):
        self.obj.append(cuerpo if isinstance(cuerpo, bytes) else cuerpo.encode("latin1"))
        return len(self.obj)

    def stream(self, datos, extra="", comprimir=True):
        if isinstance(datos, str):
            datos = datos.encode("latin1")
        if comprimir:
            datos, extra = zlib.compress(datos), extra + " /Filter /FlateDecode"
        return self.add(f"<< /Length {len(datos)} {extra} >>\nstream\n".encode("latin1") + datos + b"\nendstream")

    def guardar(self, nombre, paginas, catalogo="", info=""):
        # paginas: [(contenido u [objetos], recursos, extra)]
        arbol = len(self.obj) + 1
        self.obj.append(b"")
        hijos = []
        for contenido, recursos, extra in paginas:
            if isinstance(contenido, (str, bytes)):
                contenido = f"{self.stream(contenido)} 0 R"
            hijos.append(self.add(f"<< /Type /Page /Parent {arbol} 0 R /MediaBox [0 0 595 842] /Contents {contenido} /Resources {recursos} {extra} >>"))
        self.obj[arbol - 1] = f"<< /Type /Pages /Count {len(hijos)} /Kids [{' '.join(f'{h} 0 R' for h in hijos)}] >>".encode()
        raiz = self.add(f"<< /Type /Catalog /Pages {arbol} 0 R {catalogo.replace('PAGINA1', f'{hijos[0]} 0 R')} >>")
        ficha = self.add(f"<< {info} >>") if info else None
        salida = bytearray(b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")
        sitios = []
        for i, cuerpo in enumerate(self.obj, 1):
            sitios.append(len(salida))
            salida += f"{i} 0 obj\n".encode() + cuerpo + b"\nendobj\n"
        xref = len(salida)
        salida += f"xref\n0 {len(self.obj) + 1}\n0000000000 65535 f \n".encode() + b"".join(b"%010d 00000 n \n" % s for s in sitios)
        salida += f"trailer\n<< /Size {len(self.obj) + 1} /Root {raiz} 0 R {f'/Info {ficha} 0 R' if ficha else ''} >>\nstartxref\n{xref}\n%%EOF\n".encode()
        with open(os.path.join(AQUI, nombre), "wb") as f:
            f.write(salida)


def recortar(letras, archivo="LiberationSans-Regular.ttf", conservar_gids=False):
    opciones = subset.Options(notdef_outline=True, retain_gids=conservar_gids, hinting=False, layout_features=[], name_IDs=[], legacy_cmap=True, symbol_cmap=False)
    fuente = subset.load_font(os.path.join(FUENTES, archivo), opciones)
    s = subset.Subsetter(opciones)
    s.populate(text=letras)
    s.subset(fuente)
    b = io.BytesIO()
    fuente.save(b)
    return b.getvalue(), TTFont(io.BytesIO(b.getvalue()))


def cp(c):
    return c.encode("cp1252")[0]


def lit(texto):
    return "<" + texto.encode("cp1252").hex() + ">"


def simple(pdf, letras, archivo="LiberationSans-Regular.ttf", nombre="ABCDEF+LiberationSans"):
    datos, fuente = recortar(letras, archivo)
    f = pdf.stream(datos, f"/Length1 {len(datos)}")
    cmap, hmtx = fuente.getBestCmap(), fuente["hmtx"]
    esc = 1000 / fuente["head"].unitsPerEm
    anchos = [0] * 224
    for c in letras:
        anchos[cp(c) - 32] = round(hmtx[cmap[ord(c)]][0] * esc)
    d = pdf.add(f"<< /Type /FontDescriptor /FontName /{nombre} /Flags 32 /FontBBox [-200 -250 1100 950] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 700 /StemV 80 /FontFile2 {f} 0 R >>")
    return pdf.add(f"<< /Type /Font /Subtype /TrueType /BaseFont /{nombre} /FirstChar 32 /LastChar 255 /Widths [{' '.join(map(str, anchos))}] /Encoding /WinAnsiEncoding /FontDescriptor {d} 0 R >>")


def cid(pdf, letras, nombre="GHIJKL+LiberationSans"):
    datos, fuente = recortar(letras)
    f = pdf.stream(datos, f"/Length1 {len(datos)}")
    cmap, hmtx = fuente.getBestCmap(), fuente["hmtx"]
    esc = 1000 / fuente["head"].unitsPerEm
    gid = {c: fuente.getGlyphID(cmap[ord(c)]) for c in letras}
    w = " ".join(f"{g} [{round(hmtx[cmap[ord(c)]][0] * esc)}]" for c, g in sorted(gid.items(), key=lambda p: p[1]))
    tu = pdf.stream("/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n1 begincodespacerange <0000> <FFFF> endcodespacerange\n" + f"{len(gid)} beginbfchar\n" + "\n".join(f"<{g:04X}> <{ord(c):04X}>" for c, g in gid.items()) + "\nendbfchar endcmap end end")
    d = pdf.add(f"<< /Type /FontDescriptor /FontName /{nombre} /Flags 4 /FontBBox [-200 -250 1100 950] /ItalicAngle 0 /Ascent 905 /Descent -212 /CapHeight 700 /StemV 80 /FontFile2 {f} 0 R >>")
    h = pdf.add(f"<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{nombre} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {d} 0 R /DW 0 /W [{w}] /CIDToGIDMap /Identity >>")
    ref = pdf.add(f"<< /Type /Font /Subtype /Type0 /BaseFont /{nombre} /Encoding /Identity-H /DescendantFonts [{h} 0 R] /ToUnicode {tu} 0 R >>")
    return ref, lambda t: "<" + "".join(f"{gid[c]:04X}" for c in t) + ">"


def estandar(pdf, base="Helvetica"):
    return pdf.add(f"<< /Type /Font /Subtype /Type1 /BaseFont /{base} /Encoding /WinAnsiEncoding >>")


def ancho_helv(texto, tam):
    import fitz
    return fitz.get_text_length(texto, "helv", tam)


# 1. Fuente estándar: columnas, importes a la derecha, operadores ' y ".
p = Pdf()
f, fb, ft = estandar(p), estandar(p, "Helvetica-Bold"), estandar(p, "Times-Roman")
izq = ["Primera línea de la columna", "segunda línea con una herrata", "tercera línea del párrafo", "y la última de la izquierda."]
der = ["La columna derecha empieza", "aquí y no debe moverse", "aunque cambie la de al lado,", "ni una sola letra."]
c = f"BT /F2 20 Tf 60 760 Td {lit('Factura número 2023-014')} Tj ET\n"
c += f"0.1 0.2 0.7 rg BT /F1 11 Tf 60 720 Td {lit('Cliente: Begoña Núñez Ibáñez')} Tj 0 -18 Td {lit('Fecha: 3 de marzo de 2023')} Tj ET 0 g\n"
c += "BT /F1 11 Tf 14 TL 60 640 Td " + lit(izq[0]) + " Tj " + lit(izq[1]) + " ' 0.4 0.1 " + lit(izq[2]) + ' " 0 Tw 0 Tc ' + lit(izq[3]) + " ' ET\n"
c += "BT /F3 11 Tf 14 TL 320 640 Td " + " ".join(f"{lit(t)} Tj T*" for t in der) + " ET\n"
c += "0.6 w 60 520 475 -72 re S 60 496 m 535 496 l S 60 472 m 535 472 l S 420 520 m 420 448 l S\n"
for i, (que, cuanto) in enumerate([("Licencia anual", "120,00 €"), ("Soporte técnico", "95,50 €"), ("Total", "215,50 €")]):
    y = 504 - i * 24
    c += f"BT /F1 11 Tf 1 0 0 1 68 {y} Tm {lit(que)} Tj 1 0 0 1 {527 - ancho_helv(cuanto, 11):.3f} {y} Tm {lit(cuanto)} Tj ET\n"
titulo = "Documento de prueba"
c += f"BT /F1 11 Tf {(595 - ancho_helv(titulo, 11)) / 2:.3f} 400 Td {lit(titulo)} Tj ET\n"
c += f"BT /F1 11 Tf 60 360 Td {lit('Texto subrayado')} Tj ET 60 357.5 {ancho_helv('Texto subrayado', 11):.3f} 0.7 re f\n"
p.guardar("estandar.pdf", [(c, f"<< /Font << /F1 {f} 0 R /F2 {fb} 0 R /F3 {ft} 0 R >> >>", "")])

# 2. TrueType recortada: solo trae las letras usadas.
p = Pdf()
t1, t2 = "El plazo termina el 3 de marzo", "Año nuevo, casa nueva"
f = simple(p, "".join(sorted(set(t1 + t2))))
c = f"0.7 0.1 0.1 rg BT /F1 14 Tf 60 760 Td {lit(t1)} Tj 0 -30 Td {lit(t2)} Tj ET\n"
p.guardar("recortada.pdf", [(c, f"<< /Font << /F1 {f} 0 R >> >>", "")], info=f"/Title {lit('El plazo termina')}")

# 3. CID (Identity-H) con ToUnicode, etiquetas y la línea partida en trozos.
p = Pdf()
t1, t2 = "La reunión será el miércoles en Málaga", "Segunda línea: ñandú, pingüino y café"
f, e = cid(p, "".join(sorted(set(t1 + t2 + "jv"))))
c = "/P <</MCID 0>> BDC BT /F1 13 Tf 1 0 0 1 60 760 Tm [" + e("La r") + " 12 " + e("euni") + " -8 " + e("ón ") + "] TJ " + e("será el ") + " Tj 0.02 Tc " + e("miér") + " Tj [" + e("coles ") + " 5 " + e("en Mála") + "] TJ 0 Tc " + e("ga") + " Tj ET EMC\n"
c += "/Span <</MCID 1 /ActualText (Segunda l\\355nea: \\361and\\372, ping\\374ino y caf\\351)>> BDC BT /F1 13 Tf 1 0 0 1 60 730 Tm " + e(t2) + " Tj ET EMC\n"
arbol = len(p.obj) + 1
p.obj += [b"", b"", b""]
p.obj[arbol - 1] = f"<< /Type /StructTreeRoot /K [{arbol + 1} 0 R {arbol + 2} 0 R] >>".encode()
hoja = len(p.obj) + 3
p.obj[arbol] = f"<< /Type /StructElem /S /P /P {arbol} 0 R /Pg {hoja} 0 R /K 0 /ActualText (La reuni\\363n ser\\341 el mi\\351rcoles en M\\341laga) >>".encode("latin1")
p.obj[arbol + 1] = f"<< /Type /StructElem /S /P /P {arbol} 0 R /Pg {hoja} 0 R /K [1] >>".encode()
p.guardar("cid.pdf", [(c, f"<< /Font << /F1 {f} 0 R >> >>", "/StructParents 0")], catalogo=f"/StructTreeRoot {arbol} 0 R /MarkInfo << /Marked true >>")

# 4. Girado: a 90°, a 30° y en una página girada; además, escala en la matriz.
p = Pdf()
f = estandar(p)
c = f"BT /F1 12 Tf 0 1 -1 0 100 200 Tm {lit('Margen vertical de 1999')} Tj ET\n"
c += f"BT /F1 1 Tf 13.8564 8 -8 13.8564 200 300 Tm {lit('Borrador inclinado')} Tj ET\n"
c += f"q 1 0 0 -1 0 842 cm BT /F1 12 Tf 1 0 0 -1 200 100 Tm {lit('Eje dado la vuelta')} Tj ET Q\n"
p.guardar("girado.pdf", [(c, f"<< /Font << /F1 {f} 0 R >> >>", ""), (c, f"<< /Font << /F1 {f} 0 R >> >>", "/Rotate 90")])

# 5. Línea partida: una letra por operador, espacios hechos con saltos, dos
# estilos y un índice; y un texto con negrita fingida (pintado dos veces).
p = Pdf()
f, fb = estandar(p, "Times-Roman"), estandar(p, "Times-Bold")
import fitz
x, c = 60, "BT\n"
for palabra in ["Cada", "letra", "va", "suelta"]:
    for letra in palabra:
        c += f"/F1 12 Tf 1 0 0 1 {x:.3f} 760 Tm {lit(letra)} Tj\n"
        x += fitz.get_text_length(letra, "tiro", 12)
    x += 3.3
c += "ET\n"
c += f"BT /F2 12 Tf 60 730 Td {lit('Importe:')} Tj /F1 12 Tf 52 0 Td [{lit('mil')} -300 {lit('euros')}] TJ ET\n"
c += f"BT /F1 12 Tf 60 700 Td {lit('El valor x')} Tj 7 Tf -3 Ts {lit('i')} Tj 12 Tf 0 Ts {lit(' es positivo')} Tj ET\n".replace(" 7 Tf", " /F1 7 Tf").replace(" 12 Tf 0 Ts", " /F1 12 Tf 0 Ts")
for d in (0, 0.35):
    c += f"BT /F1 12 Tf {60 + d} 670 Td {lit('Negrita fingida')} Tj ET\n"
p.guardar("partida.pdf", [(c, f"<< /Font << /F1 {f} 0 R /F2 {fb} 0 R >> >>", "")])

# 6. Forma (cabecera) común a tres páginas; la tercera la tiene en su lista de
# recursos, pero no la dibuja.
p = Pdf()
f = estandar(p)
dentro = p.stream(f"BT /F1 12 Tf 10 10 Td {lit('Pie interior antiguo')} Tj ET", f"/Type /XObject /Subtype /Form /BBox [0 0 400 40] /Resources << /Font << /F1 {f} 0 R >> >>")
fuera = p.stream(f"q 1 0 0 1 0 0 cm /Fm1 Do Q BT /F1 12 Tf 10 50 Td {lit('Cabecera común')} Tj ET", f"/Type /XObject /Subtype /Form /BBox [0 0 400 80] /Matrix [1 0 0 1 50 700] /Resources << /Font << /F1 {f} 0 R >> /XObject << /Fm1 {dentro} 0 R >> >>")
r = p.add(f"<< /Font << /F1 {f} 0 R >> /XObject << /Fm0 {fuera} 0 R >> >>")
cuerpo = lambda n: f"BT /F1 12 Tf 60 600 Td {lit(f'Cuerpo de la página {n}')} Tj ET\n"
p.guardar("forma.pdf", [("q /Fm0 Do Q\n" + cuerpo(1), f"{r} 0 R", ""), ("q /Fm0 Do Q\n" + cuerpo(2), f"{r} 0 R", ""), (cuerpo(3), f"{r} 0 R", "")])

# 7. Una forma que solo usa la primera página, con la lista de recursos común.
p = Pdf()
f = estandar(p)
sello = p.stream(f"BT /F1 12 Tf 10 10 Td {lit('Sello provisional')} Tj ET", f"/Type /XObject /Subtype /Form /BBox [0 0 400 40] /Matrix [1 0 0 1 50 700] /Resources << /Font << /F1 {f} 0 R >> >>")
r = p.add(f"<< /Font << /F1 {f} 0 R >> /XObject << /Fm0 {sello} 0 R >> >>")
p.guardar("sello.pdf", [("q /Fm0 Do Q\n" + cuerpo(1), f"{r} 0 R", ""), (cuerpo(2), f"{r} 0 R", "")])

# 8. Escaneado con texto reconocido invisible encima.
p = Pdf()
f = estandar(p)
gris = bytes(200 if (x // 9 + y // 5) % 7 else 40 for y in range(120) for x in range(85))
img = p.stream(gris, "/Type /XObject /Subtype /Image /Width 85 /Height 120 /ColorSpace /DeviceGray /BitsPerComponent 8")
c = f"q 595 0 0 842 0 0 cm /Im0 Do Q BT 3 Tr /F1 12 Tf 60 700 Td {lit('Texto reconocido')} Tj 0 -20 Td {lit('por un programa')} Tj ET\n"
p.guardar("escaneado.pdf", [(c, f"<< /Font << /F1 {f} 0 R >> /XObject << /Im0 {img} 0 R >> >>", "")])

# 9. Firmado: campo de firma con su sello.
p = Pdf()
f = estandar(p)
sello = p.stream(f"BT /F1 9 Tf 4 10 Td {lit('Firmado por Ana Prueba')} Tj ET", f"/Type /XObject /Subtype /Form /BBox [0 0 160 30] /Resources << /Font << /F1 {f} 0 R >> >>")
v = p.add("<< /Type /Sig /Filter /Adobe.PPKLite /SubFilter /adbe.pkcs7.detached /Name (Ana Prueba) /ByteRange [0 10 20 30] /Contents <00112233> >>")
campo = p.add(f"<< /Type /Annot /Subtype /Widget /FT /Sig /T (Firma1) /F 132 /Rect [60 100 220 130] /V {v} 0 R /AP << /N {sello} 0 R >> >>")
p.guardar("firmado.pdf", [(f"BT /F1 12 Tf 60 700 Td {lit('Contrato de alquiler')} Tj ET", f"<< /Font << /F1 {f} 0 R >> >>", f"/Annots [{campo} 0 R]")], catalogo=f"/AcroForm << /SigFlags 3 /Fields [{campo} 0 R] >>")

# 10. Protegido (abre sin contraseña, pero cifrado).
d = fitz.open(os.path.join(AQUI, "firmado.pdf"))
d = fitz.open()
d.new_page().insert_text((72, 72), "Texto protegido")
d.save(os.path.join(AQUI, "protegido.pdf"), encryption=fitz.PDF_ENCRYPT_AES_128, owner_pw="dueno", user_pw="", garbage=4, deflate=True)

# 11. CFF y Type 1 (como los de LaTeX): recortadas y sin tabla de letras.
for nombre, clave in (("cff.pdf", "cff"), ("type1.pdf", "type1")):
    d = fitz.open()
    pagina = d.new_page(width=595, height=842)
    p = Pdf()
    texto = "Teorema de Young, demostrado"
    from fontTools.cffLib import CFFFontSet
    ruta = os.path.join(FUENTES, "FoxitSerif.pfb")
    crudo = open(ruta, "rb").read()
    if clave == "cff":
        fuente = TTFont(sfntVersion="OTTO")
        cs = CFFFontSet()
        cs.decompile(io.BytesIO(crudo), None)
        top = cs[0]
        nombres = {".notdef"} | {("space" if c == " " else "comma" if c == "," else c) for c in texto}
        for g in list(top.CharStrings.charStrings.keys()):
            if g not in nombres:
                top.CharStrings.charStrings.pop(g) if not top.CharStrings.charStringsAreIndexed else None
        if top.CharStrings.charStringsAreIndexed:
            viejo, orden = top.CharStrings, [g for g in top.charset if g in nombres]
            hechos = [viejo[g] for g in orden]
            viejo.charStringsIndex.items = hechos
            viejo.charStrings = {g: i for i, g in enumerate(orden)}
            top.charset = orden
        class Falso:
            def getGlyphOrder(self): return top.charset
            recalcBBoxes = False
        b = io.BytesIO()
        cs.compile(b, Falso())
        datos, archivo = b.getvalue(), "/FontFile3"
        ref = p.stream(datos, "/Subtype /Type1C")
    else:
        # Type 1 mínima hecha a mano: rectángulos en vez de letras.
        def eexec(b, clave=55665):
            sal, r = bytearray(), clave
            for x in b:
                y = x ^ (r >> 8)
                sal.append(y)
                r = ((y + r) * 52845 + 22719) & 0xFFFF
            return bytes(sal)
        def n(v):
            if -107 <= v <= 107: return bytes([v + 139])
            if 108 <= v <= 1131: v -= 108; return bytes([247 + v // 256, v % 256])
            v = -v - 108; return bytes([251 + v // 256, v % 256])
        letras = b""
        usados = [".notdef", "space"] + sorted({("comma" if c == "," else c) for c in texto if c != " "})
        for g in usados:
            if g in (".notdef", "space"):
                cuerpo_ = n(0) + n(500) + bytes([13, 14])
            else:
                alto = 300 + (ord(g[0]) * 37) % 400
                cuerpo_ = n(50) + n(500) + bytes([13]) + n(0) + n(0) + bytes([21]) + n(400) + bytes([6]) + n(alto) + bytes([7]) + n(-400) + bytes([6, 9, 14])
            cod = eexec(b"\0\0\0\0" + cuerpo_, 4330)
            letras += f"/{g} {len(cod)} RD ".encode() + cod + b" ND\n"
        claro = b"%!PS-AdobeFont-1.0: Cajas\n11 dict begin\n/FontName /Cajas def /PaintType 0 def /FontType 1 def /FontMatrix [0.001 0 0 0.001 0 0] readonly def /Encoding StandardEncoding def /FontBBox {0 -200 600 900} readonly def\ncurrentdict end\ncurrentfile eexec\n"
        privado = b"dup /Private 8 dict dup begin\n/RD {string currentfile exch readstring pop} executeonly def /ND {noaccess def} executeonly def /NP {noaccess put} executeonly def /BlueValues [] def /password 5839 def /MinFeature {16 16} def\n" + f"2 index /CharStrings {len(usados)} dict dup begin\n".encode() + letras + b"end\nend\nreadonly put\nnoaccess put\ndup /FontName get exch definefont pop\nmark currentfile closefile\n"
        cifrado = eexec(b"\1\2\3\4" + privado)
        ref = p.stream(claro + cifrado + b"\n" + (b"0" * 64 + b"\n") * 8 + b"cleartomark\n", f"/Length1 {len(claro)} /Length2 {len(cifrado)} /Length3 532")
        archivo = "/FontFile"
    if clave == "cff":
        import json
        anchos = [round(fitz.get_text_length(chr(i), "tiro", 1000)) if chr(i) in texto else 0 for i in range(32, 127)]
    else:
        anchos = [500 if chr(i) in texto else 0 for i in range(32, 127)]
    desc = p.add(f"<< /Type /FontDescriptor /FontName /MNOPQR+Cajas{clave} /Flags 6 /FontBBox [0 -200 1000 900] /ItalicAngle 0 /Ascent 700 /Descent -200 /CapHeight 700 /StemV 80 {archivo} {ref} 0 R >>")
    ft = p.add(f"<< /Type /Font /Subtype /Type1 /BaseFont /MNOPQR+Cajas{clave} /FirstChar 32 /LastChar 126 /Widths [{' '.join(map(str, anchos))}] /FontDescriptor {desc} 0 R /Encoding << /Type /Encoding /Differences [32 /space 44 /comma " + " ".join(f"{ord(c)} /{c}" for c in sorted(set(texto)) if c.isalpha()) + "] >> >>")
    c = f"BT /F1 16 Tf 60 760 Td [{lit('Teorema')} -20 {lit(' de Y')} 60 {lit('oung, demostrado')}] TJ ET\n"
    p.guardar(nombre, [(c, f"<< /Font << /F1 {ft} 0 R >> >>", "")])
print("Hechos en", AQUI)
