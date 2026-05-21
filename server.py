"""Standalone Flask server for the Novel Associations LLM Agent.

Two modes of operation, decided at runtime from the configured API keys:

  - With an Anthropic key: full live mode. New gene/phenotype pairs can be
    analyzed against PubMed + Open Targets. If an NCBI/PubMed key is also
    set, PubMed calls are faster; otherwise the agent throttles itself.

  - Without any keys: browse-only mode. The user can only consult the
    pre-computed runs for the All of Us (AoU) gene/phenotype pairs that
    ship with the repo under data/runs/novel/.
"""
import os
from flask import Flask, redirect, render_template

from config import NOVEL_RUNS_DIR
from api import routes_novel, routes_extra

if not os.path.exists(NOVEL_RUNS_DIR):
    os.makedirs(NOVEL_RUNS_DIR)

app = Flask(__name__, template_folder='templates', static_folder='static')
app.url_map.strict_slashes = False

app.register_blueprint(routes_novel.bp_novel)
app.register_blueprint(routes_extra.bp_extra)


@app.route('/')
def index():
    return redirect('/novel-associations')


@app.route('/novel-associations')
def novel_associations():
    return render_template('novel_associations.html')


if __name__ == '__main__':
    app.run(debug=True, port=5000)
