# auth.py
from fastapi import Depends, HTTPException
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from urllib.request import urlopen
from jose import jwt   # <-- use python-jose
import json, os

bearer_scheme = HTTPBearer()

AUTH0_DOMAIN = os.getenv("AUTH0_DOMAIN", "").strip().rstrip("/")
API_AUDIENCE = os.getenv("API_AUDIENCE")
ALGORITHMS = [a.strip() for a in os.getenv("ALGORITHMS", "RS256").split(",")]
CLAIMS_NAMESPACE = os.getenv("CLAIMS_NAMESPACE", "https://thryveclubs.pro/claims")

def verify_token(credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme)):
    token = credentials.credentials
    try:
        with urlopen(f"https://{AUTH0_DOMAIN}/.well-known/jwks.json") as resp:
            jwks = json.loads(resp.read())
    except Exception:
        raise HTTPException(status_code=500, detail="Unable to fetch JWKS from Auth0.")

    unverified_header = jwt.get_unverified_header(token)
    kid = unverified_header.get("kid")
    rsa_key = next(({
        "kty": k["kty"], "kid": k["kid"], "use": k["use"], "n": k["n"], "e": k["e"]
    } for k in jwks.get("keys", []) if k.get("kid") == kid), None)

    if not rsa_key:
        raise HTTPException(status_code=401, detail="Unable to find matching RSA key.")

    try:
        payload = jwt.decode(
            token,
            rsa_key,
            algorithms=ALGORITHMS,
            audience=API_AUDIENCE,
            issuer=f"https://{AUTH0_DOMAIN}/"
        )
        # expose custom namespace claims in a predictable key for downstream helpers
        custom_claims = payload.get(CLAIMS_NAMESPACE, {})
        if isinstance(custom_claims, dict):
            payload.setdefault("thryve_claims", custom_claims)
        else:
            payload.setdefault("thryve_claims", {})
        payload.setdefault("_claims_namespace", CLAIMS_NAMESPACE)
        return payload
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Token has expired.")
    except jwt.JWTClaimsError:
        raise HTTPException(status_code=401, detail="Incorrect claims. Check audience/issuer.")
    except Exception:
        raise HTTPException(status_code=401, detail="Unable to parse authentication token.")
