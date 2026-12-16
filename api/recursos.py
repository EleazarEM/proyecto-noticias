"""
Carga de los modelos exportados por la libreta y lógica de consulta.
Los recursos se cargan una sola vez al iniciar la API (lifespan).
"""

import io
import json
import logging
import os
import unicodedata
from functools import lru_cache
from pathlib import Path

import joblib
import numpy as np
import pandas as pd
import scipy.sparse as sp
from gensim.models import Word2Vec
from sklearn.metrics.pairwise import cosine_similarity, euclidean_distances
from sklearn.preprocessing import normalize

from preprocesamiento import (cargar_stopwords, lematizar_doc, normalizar,
                              quitar_ruido, quitar_stopwords, tokenizar)

log = logging.getLogger("noticias")

METRICAS = ("coseno", "euclidiana", "producto_punto")


def sin_acentos(texto):
    return "".join(c for c in unicodedata.normalize("NFD", texto) if unicodedata.category(c) != "Mn")


def puntajes(consulta, matriz, metrica="coseno"):
    """Similitud de una consulta contra todas las filas de la matriz.

    La distancia euclidiana se convierte en similitud como 1 / (1 + d).
    """
    q = consulta if sp.issparse(consulta) else np.asarray(consulta, dtype=np.float32).reshape(1, -1)
    if metrica == "coseno":
        return cosine_similarity(q, matriz).ravel()
    if metrica == "producto_punto":
        r = matriz @ q.T
        return np.asarray(r.toarray() if sp.issparse(r) else r).ravel()
    if metrica == "euclidiana":
        return 1.0 / (1.0 + euclidean_distances(q, matriz).ravel())
    raise ValueError(f"Métrica no soportada: {metrica}")


class Recursos:
    def __init__(self, dir_modelos):
        self.dir = Path(dir_modelos)
        if not (self.dir / "config.json").exists():
            raise FileNotFoundError(
                f"No se encontraron modelos en {self.dir.resolve()}. Ejecute primero la libreta.")
        self.config = json.loads((self.dir / "config.json").read_text(encoding="utf-8"))

        # --- Noticias y metadatos
        self.df = pd.read_parquet(self.dir / "noticias.parquet")
        self.df["entidades"] = self.df["entidades"].map(json.loads)
        self.ids = self.df["id"].tolist()
        self.pos = {nid: i for i, nid in enumerate(self.ids)}
        self.titulos_busqueda = self.df["titulo"].map(lambda t: sin_acentos(t.lower())).tolist()
        self.conjuntos_entidades = [set(e["PER"]) | set(e["ORG"]) | set(e["LOC"]) for e in self.df["entidades"]]
        self.fechas = pd.to_datetime(self.df["fecha"]).values.astype("datetime64[D]").astype(np.int64)

        # --- Representaciones vectoriales
        self.emb = {"titulos": np.load(self.dir / "emb_titulos.npy"),
                    "contenido": np.load(self.dir / "emb_contenido.npy")}
        self.emb_w2v = {"titulos": np.load(self.dir / "emb_w2v_titulos.npy"),
                        "contenido": np.load(self.dir / "emb_w2v_contenido.npy")}
        self.tfidf = {"titulos": joblib.load(self.dir / "tfidf_titulos.joblib"),
                      "contenido": joblib.load(self.dir / "tfidf_contenido.joblib")}
        self.X_tfidf = {"titulos": sp.load_npz(self.dir / "tfidf_titulos.npz"),
                        "contenido": sp.load_npz(self.dir / "tfidf_contenido.npz")}
        self.w2v = Word2Vec.load(str(self.dir / "word2vec.model")).wv

        # --- Términos y agrupamientos
        self.terminos = json.loads((self.dir / "terminos_categoria.json").read_text(encoding="utf-8"))
        self.agrupamientos = json.loads((self.dir / "agrupamientos.json").read_text(encoding="utf-8"))
        self.pca = {r: joblib.load(self.dir / f"pca_{r}.joblib") for r in ("titulos", "contenido")}
        self.kmeans = {r: joblib.load(self.dir / f"kmeans_{r}.joblib") for r in ("titulos", "contenido")}
        self.centroides = {(a, r): np.load(self.dir / f"centroides_{a}_{r}.npy")
                           for a in ("kmeans", "jerarquico") for r in ("titulos", "contenido")}

        # --- Procesamiento de lenguaje para consultas nuevas
        self.stopwords = cargar_stopwords()
        try:
            import spacy
            self.nlp = spacy.load("es_core_news_sm", disable=["parser"])
        except Exception as error:  # noqa: BLE001
            log.warning("spaCy no disponible (%s); se usarán tokens sin lematizar.", error)
            self.nlp = None

        self.modelo_st = None
        # Ruta o nombre desde donde se carga el modelo (en Docker, una carpeta dentro de la imagen)
        self.ruta_modelo = os.getenv("MODELO_EMBEDDINGS", self.config["modelo_embeddings"])
        # Nombre que se muestra en las respuestas
        self.nombre_modelo = self.config["modelo_embeddings"]
        if self.config.get("usa_transformer"):
            try:
                from sentence_transformers import SentenceTransformer
                self.modelo_st = SentenceTransformer(self.ruta_modelo, device="cpu")
            except Exception as error:  # noqa: BLE001
                log.warning("No se pudo cargar %s (%s). Las consultas de texto usarán Word2Vec.",
                            self.ruta_modelo, error)

        self.colores = self.config.get("colores_categoria", {})
        self.categorias = self.config["categorias"]

    # ------------------------------------------------------------------
    # Representación de textos nuevos
    # ------------------------------------------------------------------
    @property
    def embeddings_disponibles(self):
        """True si las consultas de texto pueden usar los mismos embeddings del corpus."""
        return self.modelo_st is not None or not self.config.get("usa_transformer")

    def lematizar(self, texto):
        if self.nlp is None:
            return " ".join(quitar_stopwords(tokenizar(normalizar(texto)), self.stopwords))
        return " ".join(lematizar_doc(self.nlp(quitar_ruido(texto)), self.stopwords))

    def w2v_documento(self, texto):
        tokens = quitar_stopwords(tokenizar(normalizar(texto)), self.stopwords)
        vectores = [self.w2v[t] for t in tokens if t in self.w2v]
        if not vectores:
            return np.zeros(self.w2v.vector_size, dtype=np.float32)
        return normalize(np.mean(vectores, axis=0).reshape(1, -1))[0].astype(np.float32)

    def fragmentar(self, texto):
        palabras = self.config["palabras_por_fragmento"]
        tokens = quitar_ruido(texto).split()
        fragmentos = [" ".join(tokens[i:i + palabras]) for i in range(0, len(tokens), palabras)]
        return fragmentos[:self.config["max_fragmentos"]] or [""]

    def embeber(self, texto, campo):
        """Embedding de un texto nuevo, con el mismo procedimiento de la libreta."""
        if self.modelo_st is None:
            return self.w2v_documento(texto)
        textos = [texto] if campo == "titulos" else self.fragmentar(texto)
        E = self.modelo_st.encode(textos, normalize_embeddings=True, show_progress_bar=False)
        return normalize(E.mean(axis=0, keepdims=True))[0].astype(np.float32)

    def vector_consulta(self, texto, campo, representacion):
        """Devuelve (vector de consulta, matriz del corpus, representación usada)."""
        if representacion == "tfidf":
            return self.tfidf[campo].transform([self.lematizar(texto)]), self.X_tfidf[campo], "tfidf"
        if representacion == "word2vec" or not self.embeddings_disponibles:
            return self.w2v_documento(texto), self.emb_w2v[campo], "word2vec"
        return self.embeber(texto, campo), self.emb[campo], "embeddings"

    def vector_noticia(self, i, campo, representacion):
        if representacion == "tfidf":
            return self.X_tfidf[campo][i], self.X_tfidf[campo]
        if representacion == "word2vec":
            return self.emb_w2v[campo][i], self.emb_w2v[campo]
        return self.emb[campo][i], self.emb[campo]

    # ------------------------------------------------------------------
    # Noticias
    # ------------------------------------------------------------------
    def indice(self, noticia_id):
        if noticia_id not in self.pos:
            raise KeyError(noticia_id)
        return self.pos[noticia_id]

    def noticia(self, i, completa=True, longitud_resumen=400):
        fila = self.df.iloc[i]
        datos = {
            "id": fila["id"], "titulo": fila["titulo"], "descripcion": fila["descripcion"],
            "fuente": fila["fuente"], "fecha": fila["fecha"], "categoria": fila["categoria"],
            "categoria_original": fila["categoria_original"], "url": fila["url"],
            "grupo_kmeans": int(fila["grupo_kmeans_contenido"]),
            "grupo_jerarquico": int(fila["grupo_jerarquico_contenido"]),
        }
        if completa:
            datos["contenido"] = fila["contenido"]
            datos["entidades"] = fila["entidades"]
        else:
            contenido = fila["contenido"]
            datos["contenido"] = contenido[:longitud_resumen] + ("…" if len(contenido) > longitud_resumen else "")
        return datos

    def buscar(self, texto="", categoria=None, limite=20, desplazamiento=0):
        patron = sin_acentos(texto.lower().strip())
        indices = [i for i, t in enumerate(self.titulos_busqueda)
                   if (not patron or patron in t)
                   and (categoria is None or self.df["categoria"].iat[i] == categoria)]
        return len(indices), [self.noticia(i, completa=False, longitud_resumen=200)
                              for i in indices[desplazamiento:desplazamiento + limite]]

    # ------------------------------------------------------------------
    # Similitud
    # ------------------------------------------------------------------
    @staticmethod
    def _filas_vacias(matriz):
        normas = sp.linalg.norm(matriz, axis=1) if sp.issparse(matriz) else np.linalg.norm(matriz, axis=1)
        return np.where(normas == 0)[0]

    def ranking(self, q, matriz, n, metrica, excluir=()):
        s = puntajes(q, matriz, metrica)
        # Documentos sin términos en el vocabulario (vector cero) no se recuperan
        s[self._filas_vacias(matriz)] = -np.inf
        for i in excluir:
            s[i] = -np.inf
        orden = np.argsort(-s)[:n]
        return [(int(i), float(s[i])) for i in orden]

    def resultados(self, pares, metrica):
        salida = []
        for posicion, (i, valor) in enumerate(pares, start=1):
            datos = self.noticia(i, completa=True)
            datos.pop("entidades", None)
            datos["similitud"] = round(valor, 4)
            datos["porcentaje"] = round(max(valor, 0.0) * 100, 1) if metrica != "producto_punto" \
                else round(min(max(valor, 0.0), 1.0) * 100, 1)
            datos["posicion"] = posicion
            salida.append(datos)
        return salida

    def similares_texto(self, texto, campo, n, metrica, representacion):
        q, matriz, usada = self.vector_consulta(texto, campo, representacion)
        return self.resultados(self.ranking(q, matriz, n, metrica), metrica), usada

    def similares_noticia(self, noticia_id, campo, n, metrica, representacion):
        i = self.indice(noticia_id)
        q, matriz = self.vector_noticia(i, campo, representacion)
        return self.resultados(self.ranking(q, matriz, n, metrica, excluir=[i]), metrica)

    # ------------------------------------------------------------------
    # Términos y nubes de palabras
    # ------------------------------------------------------------------
    def categoria_valida(self, categoria):
        normal = {sin_acentos(c.lower()): c for c in self.categorias}
        normal.update({sin_acentos(k.lower()): v for k, v in self.config.get("mapeo_categorias", {}).items()})
        clave = sin_acentos(categoria.lower().strip())
        if clave not in normal:
            raise KeyError(categoria)
        return normal[clave]

    def terminos_categoria(self, categoria, n, metodo):
        cat = self.categoria_valida(categoria)
        return cat, self.terminos[cat][metodo][:n]

    @lru_cache(maxsize=64)
    def nube(self, categoria, metodo="tfidf", n=150, ancho=900, alto=500):
        import random
        from wordcloud import WordCloud
        cat = self.categoria_valida(categoria)
        pesos = dict(self.terminos[cat][metodo][:n])
        azar = random.Random(42)

        def tono_gris(*_args, font_size=20, **_kwargs):
            # Palabras grandes más oscuras, pequeñas más claras (estilo sobrio)
            claridad = max(18, min(62, 66 - font_size // 2 + azar.randint(-4, 4)))
            return f"hsl(0, 0%, {claridad}%)"

        wc = WordCloud(width=ancho, height=alto, background_color="white", color_func=tono_gris,
                       max_words=n, prefer_horizontal=0.95, random_state=42, margin=4)
        imagen = wc.generate_from_frequencies(pesos).to_image()
        buffer = io.BytesIO()
        imagen.save(buffer, format="PNG")
        return buffer.getvalue()

    # ------------------------------------------------------------------
    # Word2Vec
    # ------------------------------------------------------------------
    def palabra(self, palabra):
        """Busca la palabra en el vocabulario (también sin acentos y lematizada)."""
        candidata = normalizar(palabra).replace(" ", "")
        if candidata in self.w2v:
            return candidata
        if self.nlp is not None:
            lema = self.nlp(candidata)[0].lemma_.lower() if candidata else ""
            if lema in self.w2v:
                return lema
        sin = sin_acentos(candidata)
        for w in self.w2v.index_to_key:
            if sin_acentos(w) == sin:
                return w
        raise KeyError(palabra)

    def sugerencias(self, palabra, n=8):
        prefijo = sin_acentos(normalizar(palabra))[:4]
        if not prefijo:
            return []
        return [w for w in self.w2v.index_to_key if sin_acentos(w).startswith(prefijo)][:n]

    # ------------------------------------------------------------------
    # Agrupamientos
    # ------------------------------------------------------------------
    def agrupamiento(self, algoritmo, representacion):
        datos = self.agrupamientos[representacion]
        info = datos["algoritmos"][algoritmo]
        puntos = []
        for i, (x, y, g) in enumerate(zip(datos["x"], datos["y"], info["etiquetas"])):
            puntos.append({"id": self.ids[i], "titulo": self.df["titulo"].iat[i],
                           "categoria": self.df["categoria"].iat[i], "fecha": self.df["fecha"].iat[i],
                           "fuente": self.df["fuente"].iat[i], "grupo": g, "x": x, "y": y})
        return {
            "algoritmo": algoritmo, "representacion": representacion, "k": info["k"],
            "parametros": info["parametros"], "metricas": info["metricas"],
            "varianza_explicada_pca": datos["varianza_explicada"],
            "grupos": [{k: v for k, v in g.items()} for g in info["grupos"]],
            "centroides_pca": info["centroides_pca"],
            "categorias": self.categorias, "colores_categoria": self.colores,
            "puntos": puntos,
        }

    def ubicar(self, algoritmo, representacion, n, texto=None, noticia_id=None):
        if noticia_id is not None:
            i = self.indice(noticia_id)
            vector = self.emb[representacion][i]
            excluir = [i]
        else:
            if not self.embeddings_disponibles:
                raise RuntimeError("El modelo de embeddings no está disponible para textos nuevos.")
            vector = self.embeber(texto, representacion)
            excluir = []
        xy = self.pca[representacion].transform(vector.reshape(1, -1))[0]
        if algoritmo == "kmeans":
            grupo = int(self.kmeans[representacion].predict(vector.reshape(1, -1).astype(
                self.kmeans[representacion].cluster_centers_.dtype))[0])
        else:
            grupo = int(np.argmax(self.centroides[(algoritmo, representacion)] @ vector))
        vecinos = self.ranking(vector, self.emb[representacion], n, "coseno", excluir=excluir)
        return {
            "x": float(xy[0]), "y": float(xy[1]), "grupo": grupo,
            "noticia": self.noticia(excluir[0], completa=False) if excluir else None,
            "vecinos": [{"id": self.ids[j], "titulo": self.df["titulo"].iat[j],
                         "categoria": self.df["categoria"].iat[j], "similitud": round(s, 4),
                         "x": self.agrupamientos[representacion]["x"][j],
                         "y": self.agrupamientos[representacion]["y"][j]} for j, s in vecinos],
        }

    # ------------------------------------------------------------------
    # Relaciones y grafo
    # ------------------------------------------------------------------
    def relacion(self, i, j, representacion="contenido", sim=None):
        compartidas = sorted(self.conjuntos_entidades[i] & self.conjuntos_entidades[j])
        union = self.conjuntos_entidades[i] | self.conjuntos_entidades[j]
        if sim is None:
            sim = float(self.emb[representacion][i] @ self.emb[representacion][j])
        sim_tfidf = float((self.X_tfidf["contenido"][i] @ self.X_tfidf["contenido"][j].T).toarray()[0, 0])
        dias = int(abs(self.fechas[i] - self.fechas[j]))
        return {
            "similitud_semantica": round(sim, 4),
            "similitud_tfidf": round(sim_tfidf, 4),
            "entidades_compartidas": compartidas,
            "jaccard_entidades": round(len(compartidas) / len(union), 4) if union else 0.0,
            "mismo_grupo_kmeans": bool(self.df["grupo_kmeans_contenido"].iat[i] == self.df["grupo_kmeans_contenido"].iat[j]),
            "dias_diferencia": dias,
            "posible_mismo_acontecimiento": bool(sim >= self.config["umbral_evento"] and dias <= 7
                                                  and len(compartidas) >= 2),
        }

    def nodo(self, i):
        d = self.noticia(i, completa=False, longitud_resumen=300)
        return {"id": d["id"], "titulo": d["titulo"], "categoria": d["categoria"], "fecha": d["fecha"],
                "fuente": d["fuente"], "grupo_kmeans": d["grupo_kmeans"], "resumen": d["contenido"],
                "color": self.colores.get(d["categoria"], "#888888"), "tipo": "noticia"}

    def expandir(self, representacion, n, umbral, existentes, noticia_id=None, texto=None,
                 excluir_existentes=True):
        """Paso del grafo incremental: devuelve nodos nuevos y aristas sobre el umbral."""
        E = self.emb[representacion]
        existentes_idx = [self.pos[e] for e in existentes if e in self.pos]

        if noticia_id is not None:
            semilla = self.indice(noticia_id)
            q = E[semilla]
            excluir = {semilla} | (set(existentes_idx) if excluir_existentes else set())
            nodo_semilla = self.nodo(semilla)
        else:
            if not self.embeddings_disponibles:
                raise RuntimeError("El modelo de embeddings no está disponible para textos nuevos.")
            semilla = None
            q = self.embeber(texto, representacion)
            excluir = set(existentes_idx) if excluir_existentes else set()
            nodo_semilla = {"id": "consulta", "titulo": texto[:140], "categoria": "Consulta",
                            "fecha": None, "fuente": "Texto introducido", "grupo_kmeans": None,
                            "resumen": texto[:300], "color": "#222222", "tipo": "consulta"}

        candidatos = self.ranking(q, E, n, "coseno", excluir=list(excluir))
        nuevos = [(j, s) for j, s in candidatos if s >= umbral]

        aristas, vistas = [], set()

        def agregar(a, b, sim, id_a, id_b):
            clave = tuple(sorted((id_a, id_b)))
            if clave in vistas or id_a == id_b:
                return
            vistas.add(clave)
            arista = {"source": id_a, "target": id_b, "peso": round(sim, 4)}
            if a is not None and b is not None:
                arista.update(self.relacion(a, b, representacion, sim))
            aristas.append(arista)

        # Semilla con los nuevos nodos y con los nodos ya presentes
        id_semilla = nodo_semilla["id"]
        objetivos = {j for j, _ in nuevos} | set(existentes_idx)
        for j in objetivos:
            sim = float(q @ E[j])
            if sim >= umbral:
                agregar(semilla, j, sim, id_semilla, self.ids[j])

        # Nuevos nodos entre sí y con los existentes
        nuevos_idx = [j for j, _ in nuevos]
        todos = nuevos_idx + [e for e in existentes_idx if e not in nuevos_idx and e != semilla]
        if nuevos_idx and todos:
            S = E[nuevos_idx] @ E[todos].T
            for a_pos, a in enumerate(nuevos_idx):
                for b_pos, b in enumerate(todos):
                    if a != b and S[a_pos, b_pos] >= umbral:
                        agregar(a, b, float(S[a_pos, b_pos]), self.ids[a], self.ids[b])

        return {
            "semilla": nodo_semilla,
            "nodos": [dict(self.nodo(j), similitud_semilla=round(s, 4)) for j, s in nuevos],
            "aristas": aristas,
            "descartados_por_umbral": len(candidatos) - len(nuevos),
            "similitud_maxima": round(candidatos[0][1], 4) if candidatos else None,
        }
