.PHONY: install dev api web test eval tune train pdf demo docker infra-validate

install:  ## Install backend and frontend dependencies
	cd backend && uv sync
	cd frontend && npm install

dev:  ## Run API (:8000) and dashboard (:5173) together
	@trap 'kill 0' INT TERM; \
	(cd backend && uv run uvicorn app.main:app --reload --port 8000) & \
	(cd frontend && npm run dev) & \
	wait

api:
	cd backend && uv run uvicorn app.main:app --reload --port 8000

web:
	cd frontend && npm run dev

test:  ## Backend and frontend tests, frontend type-check and build
	cd backend && uv run pytest -q
	cd frontend && npm test && npm run build

eval:  ## RAG evaluation on the held-out test split (writes backend/eval/results.md)
	cd backend && uv run python -m eval.run_eval

tune:  ## Tune abstain thresholds and answerer settings on the dev split
	cd backend && uv run python -m eval.tune

train:  ## Retrain the fraud model and write its metrics
	cd backend && uv run python -m app.fraud.model

pdf:  ## Re-render the quarterly report PDF from its Markdown source
	cd backend && uv run python scripts/build_pdf.py data/corpus/q3-2026-quarterly-report.md

demo:  ## Build the static live demo into frontend/dist-demo
	cd backend && uv run python -m scripts.demo_data && uv run python -m scripts.demo_parity
	cd frontend && npm run test:demo && npm run build:demo

reset:  ## Delete the local SQLite database (re-seeded on next start)
	rm -f backend/data/ledgerline*.db*

docker:  ## Postgres + pgvector and the app on :8000
	docker compose up --build

infra-validate:  ## terraform fmt + validate (via Docker)
	docker run --rm -v "$(PWD)/infra/terraform":/w -w /w hashicorp/terraform:1.13 fmt -check -recursive
	docker run --rm -v "$(PWD)/infra/terraform":/w -w /w --entrypoint sh hashicorp/terraform:1.13 -c "terraform init -backend=false -input=false >/dev/null && terraform validate"
