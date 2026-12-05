.PHONY: install tests format lint

install:
	python -m pip install --upgrade pip
	python -m pip install -r backend/requirements.txt

tests:
	python -m pytest -vv backend/tests/

format:
	python -m black backend

lint:
	python -m pylint --disable=R,C backend