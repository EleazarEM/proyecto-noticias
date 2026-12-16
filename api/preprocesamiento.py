"""
Funciones de normalización y limpieza de texto.

Son las mismas que se definen en la libreta de experimentación, para que
las consultas que recibe la API se procesen exactamente igual que las
noticias con las que se entrenaron el vectorizador TF-IDF y Word2Vec.
"""

import html
import re
import unicodedata

# --- INICIO FUNCIONES DE PREPROCESAMIENTO ---
PATRON_HTML = re.compile(r"<[^>]+>")
# Pie de página que El País agrega a sus artículos de opinión
PATRON_PIE_PAGINA = re.compile(r"Puedes seguir (a )?EL PA[IÍ]S[^.]*?(Newsletter|boletín|Twitter|Facebook)[^.]*\.?",
                               re.IGNORECASE)
PATRON_URL = re.compile(r"(https?://\S+|www\.\S+)")
PATRON_CORREO = re.compile(r"\S+@\S+\.\S+")
PATRON_NO_LETRAS = re.compile(r"[^a-záéíóúüñ\s]")
PATRON_ESPACIOS = re.compile(r"\s+")
PATRON_TOKEN = re.compile(r"[a-záéíóúüñ]+")

# Palabras vacías adicionales a las de NLTK: verbos auxiliares, adverbios
# muy frecuentes y restos de la maquetación del periódico.
STOPWORDS_EXTRA = {
    "si", "ser", "haber", "hacer", "poder", "decir", "ir", "estar", "tener",
    "dar", "ver", "parecer", "deber", "querer", "llevar", "quedar", "pasar",
    "año", "años", "vez", "veces", "así", "solo", "sólo", "además", "ahora",
    "hoy", "ayer", "tras", "según", "cada", "mismo", "misma", "mismos",
    "parte", "embargo", "aunque", "pues", "bien", "también", "ya", "aún",
    "todavía", "mientras", "ello", "uno", "una", "dos", "tres", "cuatro",
    "cinco", "primer", "primero", "primera", "último", "última", "gran",
    "mayor", "menor", "mucho", "mucha", "muchos", "muchas", "poco", "otro",
    "otra", "otros", "otras", "todo", "toda", "todos", "todas", "cosa",
    "caso", "forma", "manera", "momento", "día", "días", "mes", "meses",
    "lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo",
    "foto", "efe", "europa press", "elpais", "atlas", "the", "of", "and",
    "por", "para", "sino", "cuyo", "cuya", "tan", "tanto", "tanta", "casi",
    "nunca", "siempre", "luego", "entonces", "allí", "aquí", "ahí", "dentro",
    "fuera", "sobre", "bajo", "ante", "hacia", "hasta", "desde", "entre",
    "señor", "señora", "don", "doña", "mil", "millón",
    "él", "ella", "ellos", "ellas", "yo", "tú", "usted", "ustedes", "nosotros",
    "vosotros", "suyo", "suya", "cual", "cuál", "cualquier", "cualquiera",
    "algún", "alguno", "alguna", "ningún", "ninguno", "ninguna", "incluso",
    "quizá", "quizás", "cómo", "dónde", "cuándo", "qué", "quién", "tal",
}


def quitar_ruido(texto):
    """Elimina etiquetas HTML, URLs, correos y el pie de página repetido,
    conservando las mayúsculas.

    Se usa antes del análisis con spaCy (la lematización y el NER
    funcionan mejor con el texto en su forma original).
    """
    if not isinstance(texto, str):
        return ""
    texto = html.unescape(texto)
    texto = PATRON_HTML.sub(" ", texto)
    texto = PATRON_PIE_PAGINA.sub(" ", texto)
    texto = PATRON_URL.sub(" ", texto)
    texto = PATRON_CORREO.sub(" ", texto)
    texto = unicodedata.normalize("NFC", texto)
    return PATRON_ESPACIOS.sub(" ", texto).strip()


def normalizar(texto):
    """Minúsculas + sin HTML/URLs + solo letras del español."""
    texto = quitar_ruido(texto).lower()
    texto = PATRON_NO_LETRAS.sub(" ", texto)
    return PATRON_ESPACIOS.sub(" ", texto).strip()


def tokenizar(texto):
    """Divide un texto normalizado en palabras."""
    return PATRON_TOKEN.findall(texto)


def quitar_stopwords(tokens, stopwords, longitud_minima=2):
    """Elimina palabras vacías y tokens demasiado cortos."""
    return [t for t in tokens if t not in stopwords and len(t) >= longitud_minima]


def lematizar_doc(doc, stopwords, longitud_minima=2):
    """Devuelve los lemas (en minúsculas) de un documento de spaCy."""
    lemas = []
    for tok in doc:
        if not tok.is_alpha or tok.lower_ in stopwords:
            continue
        # spaCy separa los pronombres enclíticos: "hacerlo" -> "hacer él"
        for lema in tok.lemma_.lower().split():
            if lema not in stopwords and len(lema) >= longitud_minima:
                lemas.append(lema)
    return lemas
# --- FIN FUNCIONES DE PREPROCESAMIENTO ---


def cargar_stopwords():
    """Stopwords de NLTK en español más las adicionales del proyecto."""
    try:
        from nltk.corpus import stopwords as sw
        base = set(sw.words("spanish"))
    except LookupError:
        import nltk
        nltk.download("stopwords", quiet=True)
        from nltk.corpus import stopwords as sw
        base = set(sw.words("spanish"))
    return base | STOPWORDS_EXTRA
