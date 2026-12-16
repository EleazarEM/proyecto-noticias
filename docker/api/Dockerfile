# Imagen de la API (FastAPI + modelos entrenados)
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

WORKDIR /app

# 1) Bibliotecas. PyTorch solo CPU para que la imagen sea más ligera.
COPY api/requirements.txt api/requirements.txt
RUN pip install torch --index-url https://download.pytorch.org/whl/cpu \
 && pip install -r api/requirements.txt \
 && python -m spacy download es_core_news_sm \
 && python -m nltk.downloader -d /usr/local/share/nltk_data stopwords

# 2) Modelo de Sentence Transformers dentro de la imagen (no se descarga al arrancar)
ARG MODELO_ST=sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2
RUN python -c "from sentence_transformers import SentenceTransformer; SentenceTransformer('${MODELO_ST}', device='cpu').save('/opt/modelo_st')"

# 3) Código de la API y modelos entrenados en la libreta
COPY api/ api/
COPY modelos/ modelos/

ENV MODELOS_DIR=/app/modelos \
    WEB_DIR=/app/sin_web \
    MODELO_EMBEDDINGS=/opt/modelo_st \
    HF_HUB_OFFLINE=1 \
    TRANSFORMERS_OFFLINE=1

WORKDIR /app/api
EXPOSE 8000

# La API está lista cuando /health responde (los modelos tardan unos segundos en cargar)
HEALTHCHECK --interval=10s --timeout=5s --start-period=120s --retries=12 \
  CMD python -c "import urllib.request, sys; sys.exit(0 if urllib.request.urlopen('http://localhost:8000/health', timeout=4).status == 200 else 1)"

CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "8000"]
