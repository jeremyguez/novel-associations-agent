"""Misc API routes shared across the app (kept tiny on purpose).

This blueprint is registered under /api so the existing frontend code that
calls /api/get_top_tissues keeps working without any changes.
"""
from flask import Blueprint, request, jsonify

from utils.data_loader import data_loader

bp_extra = Blueprint('api_extra', __name__, url_prefix='/api')


@bp_extra.route('/get_top_tissues', methods=['GET'])
def get_top_tissues():
    """Return top 10 GTEx tissues by median TPM for a gene."""
    gene_name = request.args.get('gene_name')
    if not gene_name:
        return jsonify({"error": "Missing gene_name parameter"}), 400

    top_tissues = data_loader.get_top_tissues(gene_name, top_n=10)
    if not top_tissues:
        return jsonify({"error": f"No expression data found for {gene_name}"}), 404

    return jsonify({"tissues": top_tissues})
