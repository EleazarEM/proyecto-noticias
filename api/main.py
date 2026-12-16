"""
API REST para la consulta y el análisis de noticias.

Docker:  docker compose up -d --build
    Página web:              http://localhost:8080
    Documentación de la API: http://localhost:8000/docs

Sin Docker, desde la carpeta api/:
    uvicorn main:app --port 8000      (la web queda en http://localhost:8000/app/)
"""

import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import List, Literal, Optional

from fastapi import FastAPI, HTTPException, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, model_validator

from recursos import Recursos

logging.basicConfig(level=logging.INFO)

AQUI = Path(__file__).resolve().parent
DIR_MODELOS = Path(os.getenv("MODELOS_DIR", AQUI.parent / "modelos"))
DIR_WEB = Path(os.getenv("WEB_DIR", AQUI.parent / "web"))

recursos = {}


@asynccontextmanager
async def lifespan(app: FastAPI):
    recursos["r"] = Recursos(DIR_MODELOS)
    yield
    recursos.clear()


app = FastAPI(
    title="API de exploración de noticias",
    description=(
        "Servicios para consultar términos representativos, nubes de palabras, noticias similares "
        "(títulos y contenidos), embeddings de palabras, agrupamientos (K-means y jerárquico) "
        "y relaciones entre noticias."
    ),
    version="1.0.0",
    docs_url="/docs",
    redoc_url="/redoc",
    lifespan=lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


def R() -> Recursos:
    if "r" not in recursos:
        raise HTTPException(status_code=503, detail="Los modelos aún no están cargados.")
    return recursos["r"]


Metrica = Literal["coseno", "euclidiana", "producto_punto"]
Representacion = Literal["embeddings", "tfidf", "word2vec"]
Campo = Literal["titulos", "contenido"]
Algoritmo = Literal["kmeans", "jerarquico"]


# ----------------------------------------------------------------------
# Esquemas
# ----------------------------------------------------------------------
class SimilaresRequest(BaseModel):
    texto: str = Field(..., min_length=3, description="Título o contenido de la noticia de consulta.")
    n: int = Field(5, ge=1, le=50, description="Número de noticias que se desea recuperar.")
    metrica: Metrica = Field("coseno", description="Métrica de similitud.")
    representacion: Representacion = Field(
        "embeddings", description="embeddings (Sentence Transformers), tfidf (línea base) o word2vec (promedio).")
    model_config = ConfigDict(json_schema_extra={"example": {
        "texto": "El Gobierno aprueba los presupuestos generales del Estado", "n": 5,
        "metrica": "coseno", "representacion": "embeddings"}})


class NoticiaResultado(BaseModel):
    posicion: int
    id: str
    titulo: str
    descripcion: str
    contenido: str
    fuente: str
    fecha: str
    categoria: str
    categoria_original: str
    url: str
    grupo_kmeans: int
    grupo_jerarquico: int
    similitud: float
    porcentaje: float


class SimilaresResponse(BaseModel):
    campo: Campo
    metrica: Metrica
    representacion: str
    modelo: str
    resultados: List[NoticiaResultado]


class UbicarRequest(BaseModel):
    texto: Optional[str] = Field(None, min_length=3, description="Texto de una noticia nueva.")
    id: Optional[str] = Field(None, description="Identificador de una noticia del corpus.")
    algoritmo: Algoritmo = "kmeans"
    representacion: Campo = "contenido"
    n: int = Field(10, ge=1, le=50, description="Número de noticias cercanas a resaltar.")

    @model_validator(mode="after")
    def texto_o_id(self):
        if not self.texto and not self.id:
            raise ValueError("Debe indicar 'texto' o 'id'.")
        return self


class ExpandirRequest(BaseModel):
    id: Optional[str] = Field(None, description="Noticia desde la que se expande el grafo.")
    texto: Optional[str] = Field(None, min_length=3, description="Texto libre como nodo inicial.")
    n: int = Field(5, ge=1, le=30, description="Número de noticias similares a agregar.")
    umbral: float = Field(0.5, ge=-1, le=1, description="Similitud mínima para crear una arista.")
    representacion: Campo = "contenido"
    existentes: List[str] = Field(default_factory=list, description="Ids de los nodos que ya están en el grafo.")
    excluir_existentes: bool = Field(True, description="No volver a recuperar nodos ya presentes.")

    @model_validator(mode="after")
    def texto_o_id(self):
        if not self.texto and not self.id:
            raise ValueError("Debe indicar 'texto' o 'id'.")
        return self


# ----------------------------------------------------------------------
# Sistema
# ----------------------------------------------------------------------
@app.get("/", include_in_schema=False)
def inicio():
    # Con Docker la web está en otro contenedor (puerto 8080); aquí se muestra la documentación
    return RedirectResponse(url="/app/" if DIR_WEB.exists() else "/docs")


@app.get("/health", tags=["Sistema"])
def health():
    r = recursos.get("r")
    return {
        "status": "ok" if r else "cargando",
        "noticias": len(r.df) if r else 0,
        "modelo_embeddings": r.nombre_modelo if r else None,
        "modelo_embeddings_cargado": bool(r and r.modelo_st is not None),
        "consultas_con_embeddings": bool(r and r.embeddings_disponibles),
        "spacy_cargado": bool(r and r.nlp is not None),
    }


@app.get("/config", tags=["Sistema"])
def configuracion():
    r = R()
    return {**r.config, "modelo_embeddings_cargado": r.modelo_st is not None,
            "consultas_con_embeddings": r.embeddings_disponibles}


# ----------------------------------------------------------------------
# Noticias
# ----------------------------------------------------------------------
@app.get("/categorias", tags=["Noticias"])
def categorias():
    r = R()
    conteo = r.df["categoria"].value_counts().to_dict()
    originales = r.df.groupby("categoria")["categoria_original"].first().to_dict()
    return [{"categoria": c, "categoria_original": originales[c], "noticias": int(conteo.get(c, 0)),
             "color": r.colores.get(c)} for c in r.categorias]


@app.get("/noticias", tags=["Noticias"])
def listar_noticias(q: str = Query("", description="Texto a buscar en los títulos."),
                    categoria: Optional[str] = None,
                    limite: int = Query(20, ge=1, le=100),
                    desplazamiento: int = Query(0, ge=0)):
    r = R()
    if categoria:
        try:
            categoria = r.categoria_valida(categoria)
        except KeyError:
            raise HTTPException(404, f"Categoría no encontrada: {categoria}")
    total, noticias = r.buscar(q, categoria, limite, desplazamiento)
    return {"total": total, "noticias": noticias}


@app.get("/noticias/{noticia_id}", tags=["Noticias"])
def obtener_noticia(noticia_id: str):
    r = R()
    try:
        return r.noticia(r.indice(noticia_id))
    except KeyError:
        raise HTTPException(404, f"Noticia no encontrada: {noticia_id}")


@app.get("/noticias/{noticia_id}/similares", tags=["Similitud"])
def similares_de_noticia(noticia_id: str, campo: Campo = "contenido", n: int = Query(5, ge=1, le=50),
                         metrica: Metrica = "coseno", representacion: Representacion = "embeddings"):
    """Noticias más parecidas a una noticia del corpus (usa los vectores ya almacenados)."""
    r = R()
    try:
        return {"id": noticia_id, "campo": campo, "metrica": metrica, "representacion": representacion,
                "resultados": r.similares_noticia(noticia_id, campo, n, metrica, representacion)}
    except KeyError:
        raise HTTPException(404, f"Noticia no encontrada: {noticia_id}")


# ----------------------------------------------------------------------
# Términos representativos y nubes de palabras
# ----------------------------------------------------------------------
@app.get("/terminos/{categoria}", tags=["Términos"])
def terminos_representativos(categoria: str, n: int = Query(20, ge=1, le=300),
                             metodo: Literal["tfidf", "frecuencia"] = "tfidf"):
    """Términos más representativos de una categoría con su valor de importancia."""
    r = R()
    try:
        cat, terminos = r.terminos_categoria(categoria, n, metodo)
    except KeyError:
        raise HTTPException(404, f"Categoría no encontrada: {categoria}. Disponibles: {r.categorias}")
    return {"categoria": cat, "metodo": metodo, "n": len(terminos),
            "terminos": [{"termino": t, "importancia": v} for t, v in terminos]}


@app.get("/nube/{categoria}", tags=["Términos"], response_class=Response,
         responses={200: {"content": {"image/png": {}}}})
def nube_de_palabras(categoria: str, metodo: Literal["tfidf", "frecuencia"] = "tfidf",
                     n: int = Query(150, ge=10, le=300)):
    """Imagen PNG de la nube de palabras de la categoría."""
    r = R()
    try:
        imagen = r.nube(categoria, metodo, n)
    except KeyError:
        raise HTTPException(404, f"Categoría no encontrada: {categoria}")
    return Response(content=imagen, media_type="image/png")


# ----------------------------------------------------------------------
# Recuperación de noticias similares
# ----------------------------------------------------------------------
def _similares(req: SimilaresRequest, campo):
    r = R()
    resultados, usada = r.similares_texto(req.texto, campo, req.n, req.metrica, req.representacion)
    modelo = {"embeddings": r.nombre_modelo, "tfidf": f"TF-IDF ({campo})",
              "word2vec": "Word2Vec (promedio)"}[usada]
    return {"campo": campo, "metrica": req.metrica, "representacion": usada, "modelo": modelo,
            "resultados": resultados}


@app.post("/similares/titulos", tags=["Similitud"], response_model=SimilaresResponse)
def similares_por_titulo(req: SimilaresRequest):
    """Compara el embedding del texto recibido con los embeddings de los títulos almacenados."""
    return _similares(req, "titulos")


@app.post("/similares/contenido", tags=["Similitud"], response_model=SimilaresResponse)
def similares_por_contenido(req: SimilaresRequest):
    """Compara el embedding del texto recibido con los embeddings de los contenidos almacenados."""
    return _similares(req, "contenido")


# ----------------------------------------------------------------------
# Embeddings de palabras
# ----------------------------------------------------------------------
def _palabra(r, palabra):
    try:
        return r.palabra(palabra)
    except KeyError:
        raise HTTPException(404, detail={"mensaje": f"'{palabra}' no está en el vocabulario de Word2Vec.",
                                         "sugerencias": r.sugerencias(palabra)})


@app.get("/palabras/{palabra}/vector", tags=["Palabras"])
def vector_de_palabra(palabra: str):
    """Vector Word2Vec de una palabra."""
    r = R()
    w = _palabra(r, palabra)
    return {"palabra": palabra, "palabra_vocabulario": w, "dimension": r.w2v.vector_size,
            "frecuencia": int(r.w2v.get_vecattr(w, "count")), "vector": r.w2v[w].round(6).tolist()}


@app.get("/palabras/{palabra}/similares", tags=["Palabras"])
def palabras_similares(palabra: str, n: int = Query(10, ge=1, le=100)):
    """Las N palabras más similares con su similitud coseno."""
    r = R()
    w = _palabra(r, palabra)
    return {"palabra": palabra, "palabra_vocabulario": w,
            "similares": [{"palabra": p, "similitud": round(float(s), 4)} for p, s in r.w2v.most_similar(w, topn=n)]}


@app.get("/palabras/similitud", tags=["Palabras"])
def similitud_palabras(palabra1: str, palabra2: str):
    """Similitud coseno entre dos palabras."""
    r = R()
    a, b = _palabra(r, palabra1), _palabra(r, palabra2)
    return {"palabra1": a, "palabra2": b, "similitud": round(float(r.w2v.similarity(a, b)), 4)}


# ----------------------------------------------------------------------
# Agrupamientos
# ----------------------------------------------------------------------
@app.get("/agrupamiento/kmeans", tags=["Agrupamiento"])
def agrupamiento_kmeans(representacion: Campo = "contenido"):
    """Grupos de K-means, coordenadas PCA y datos para graficar (precalculados)."""
    return R().agrupamiento("kmeans", representacion)


@app.get("/agrupamiento/jerarquico", tags=["Agrupamiento"])
def agrupamiento_jerarquico(representacion: Campo = "contenido"):
    """Grupos del clustering jerárquico aglomerativo, coordenadas PCA y datos para graficar."""
    return R().agrupamiento("jerarquico", representacion)


@app.post("/agrupamiento/ubicar", tags=["Agrupamiento"])
def ubicar_noticia(req: UbicarRequest):
    """Proyecta una noticia (nueva o del corpus) en el plano PCA, asigna su grupo y devuelve las más cercanas."""
    r = R()
    try:
        return r.ubicar(req.algoritmo, req.representacion, req.n, texto=req.texto, noticia_id=req.id)
    except KeyError:
        raise HTTPException(404, f"Noticia no encontrada: {req.id}")
    except RuntimeError as error:
        raise HTTPException(503, str(error))


# ----------------------------------------------------------------------
# Relaciones entre noticias (grafo)
# ----------------------------------------------------------------------
@app.post("/grafo/expandir", tags=["Relaciones"])
def expandir_grafo(req: ExpandirRequest):
    """Recupera las N noticias más similares a un nodo y las aristas cuya similitud supera el umbral."""
    r = R()
    try:
        return r.expandir(req.representacion, req.n, req.umbral, req.existentes,
                          noticia_id=req.id, texto=req.texto, excluir_existentes=req.excluir_existentes)
    except KeyError:
        raise HTTPException(404, f"Noticia no encontrada: {req.id}")
    except RuntimeError as error:
        raise HTTPException(503, str(error))


@app.get("/relacion/{id1}/{id2}", tags=["Relaciones"])
def relacion_entre_noticias(id1: str, id2: str, representacion: Campo = "contenido"):
    """Similitud semántica y léxica, entidades compartidas y proximidad temporal entre dos noticias."""
    r = R()
    try:
        i, j = r.indice(id1), r.indice(id2)
    except KeyError as error:
        raise HTTPException(404, f"Noticia no encontrada: {error}")
    return {"id1": id1, "id2": id2, **r.relacion(i, j, representacion)}


# ----------------------------------------------------------------------
# Aplicación web
# ----------------------------------------------------------------------
if DIR_WEB.exists():
    app.mount("/app", StaticFiles(directory=DIR_WEB, html=True), name="web")
