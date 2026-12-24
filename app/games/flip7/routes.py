from flask import jsonify, render_template, request

from app import db
from app.helpers import make_blueprint, require_auth

bp = make_blueprint("flip7", __name__, __file__)


def _int(val, default=0):
    try:
        return int(val)
    except (TypeError, ValueError):
        return default


@bp.route("/")
@require_auth()
def page():
    return render_template(bp.get_templates_path("flip7.html"))


@bp.route("/game")
@require_auth()
def flip7_game():
    return render_template(bp.get_templates_path("flip7Game.html"))


@bp.route("/submit", methods=["POST"])
@require_auth()
def flip7_submit():
    data = request.get_json(silent=True) or {}
    joueurs = data.get("joueurs", [])

    # {id_joueur: score}. Un id manquant (None) est refusé par create_partie.
    scores = {j.get("id"): _int(j.get("score")) for j in joueurs}
    if any(score < 0 for score in scores.values()):
        return jsonify({"message": "Les scores ne peuvent pas être négatifs."}), 400

    try:
        partie_id = db.create_partie(
            {"jeu": "flip7", "nb_joueurs": _int(data.get("nb_joueurs"), len(joueurs)), "scores": scores}
        )
    except ValueError as exc:
        return jsonify({"message": str(exc)}), 400
    return jsonify({"ok": True, "partie_id": partie_id})
