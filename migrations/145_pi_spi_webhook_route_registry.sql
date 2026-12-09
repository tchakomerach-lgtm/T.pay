-- 145: private, cross-tenant PI-SPI webhook routing directory.
-- A stable identity HMAC prevents cross-organization collisions across route-key rotations.
-- Versioned route HMACs support controlled key rotation without storing raw provider identifiers.
-- SECURITY DEFINER functions are owned by a dedicated NOLOGIN/NOSUPERUSER/NOBYPASSRLS role.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tpay_pi_spi_route_owner') THEN
    CREATE ROLE tpay_pi_spi_route_owner NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'tpay_pi_spi_route_owner'
      AND (rolcanlogin OR rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_OWNER_ROLE_MUST_BE_NOLOGIN_NOSUPERUSER_NOBYPASSRLS';
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tpay_pi_spi_route_access') THEN
    CREATE ROLE tpay_pi_spi_route_access NOLOGIN NOSUPERUSER NOBYPASSRLS;
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'tpay_pi_spi_route_access'
      AND (rolcanlogin OR rolsuper OR rolbypassrls)
  ) THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_ACCESS_ROLE_MUST_BE_NOLOGIN_NOSUPERUSER_NOBYPASSRLS';
  END IF;

  IF session_user <> 'tpay_pi_spi_route_owner'
     AND NOT pg_has_role(session_user, 'tpay_pi_spi_route_owner', 'MEMBER') THEN
    EXECUTE format('GRANT tpay_pi_spi_route_owner TO %I', session_user);
  END IF;
END;
$$;

GRANT USAGE, CREATE ON SCHEMA public TO tpay_pi_spi_route_owner;
GRANT REFERENCES ON public.organizations TO tpay_pi_spi_route_owner;
GRANT USAGE ON SCHEMA public TO tpay_pi_spi_route_access;
SET ROLE tpay_pi_spi_route_owner;

CREATE TABLE IF NOT EXISTS public.pi_spi_webhook_route_identities (
  route_identity_hmac text PRIMARY KEY
    CHECK (route_identity_hmac ~ '^[a-f0-9]{64}$'),
  organization_id uuid NOT NULL
    REFERENCES public.organizations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.pi_spi_webhook_route_keys (
  route_key_version text NOT NULL
    CHECK (route_key_version ~ '^[A-Za-z0-9_-]{1,32}$'),
  route_key_hmac text NOT NULL
    CHECK (route_key_hmac ~ '^[a-f0-9]{64}$'),
  route_identity_hmac text NOT NULL
    REFERENCES public.pi_spi_webhook_route_identities(route_identity_hmac) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (route_key_version, route_key_hmac),
  UNIQUE (route_identity_hmac, route_key_version)
);

REVOKE ALL ON public.pi_spi_webhook_route_identities FROM PUBLIC;
REVOKE ALL ON public.pi_spi_webhook_route_keys FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.register_pi_spi_webhook_route(
  p_route_identity_hmac text,
  p_route_key_version text,
  p_route_key_hmac text,
  p_organization_id uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  registered_organization uuid;
  registered_identity text;
BEGIN
  IF NOT pg_has_role(session_user, 'tpay_pi_spi_route_access', 'MEMBER') THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_ACCESS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_route_identity_hmac IS NULL
     OR p_route_key_version IS NULL
     OR p_route_key_hmac IS NULL
     OR p_organization_id IS NULL
     OR p_route_identity_hmac !~ '^[a-f0-9]{64}$'
     OR p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_identities(route_identity_hmac, organization_id)
  VALUES (p_route_identity_hmac, p_organization_id)
  ON CONFLICT (route_identity_hmac) DO NOTHING;

  SELECT identity.organization_id
    INTO registered_organization
  FROM public.pi_spi_webhook_route_identities AS identity
  WHERE identity.route_identity_hmac = p_route_identity_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_IDENTITY_COLLISION' USING ERRCODE = '23505';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_keys(route_key_version, route_key_hmac, route_identity_hmac)
  VALUES (p_route_key_version, p_route_key_hmac, p_route_identity_hmac)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT route.route_identity_hmac
    INTO registered_identity
  FROM public.pi_spi_webhook_route_keys AS route
  WHERE route.route_key_version = p_route_key_version
    AND route.route_key_hmac = p_route_key_hmac;

  IF registered_identity IS DISTINCT FROM p_route_identity_hmac THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_KEY_COLLISION' USING ERRCODE = '23505';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.resolve_pi_spi_webhook_organization(
  p_route_key_version text,
  p_route_key_hmac text
)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
DECLARE
  resolved_organization uuid;
BEGIN
  IF NOT pg_has_role(session_user, 'tpay_pi_spi_route_access', 'MEMBER') THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_ACCESS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  IF p_route_key_version IS NULL
     OR p_route_key_hmac IS NULL
     OR p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT identity.organization_id
    INTO resolved_organization
  FROM public.pi_spi_webhook_route_keys AS route
  JOIN public.pi_spi_webhook_route_identities AS identity
    ON identity.route_identity_hmac = route.route_identity_hmac
  WHERE route.route_key_version = p_route_key_version
    AND route.route_key_hmac = p_route_key_hmac;

  RETURN resolved_organization;
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_pi_spi_webhook_route_organizations()
RETURNS TABLE(organization_id uuid)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $function$
BEGIN
  IF NOT pg_has_role(session_user, 'tpay_pi_spi_route_access', 'MEMBER') THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_ACCESS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT DISTINCT identity.organization_id
    FROM public.pi_spi_webhook_route_identities AS identity
    ORDER BY identity.organization_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_pi_spi_webhook_route_organizations() FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.list_pi_spi_webhook_route_organizations() TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_identities IS
  'Private stable HMAC identity map for cross-tenant PI-SPI webhook routing. Direct table access is denied.';
COMMENT ON TABLE public.pi_spi_webhook_route_keys IS
  'Private versioned HMAC route-key map. Multiple versions may resolve to one stable route identity.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, text, uuid) IS
  'Registers stable identity and versioned route digest atomically with a payment attempt; requires tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from a versioned HMAC route digest; requires tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.list_pi_spi_webhook_route_organizations() IS
  'Returns distinct organizations with PI-SPI routes to a trusted worker scheduler; requires tpay_pi_spi_route_access.';

RESET ROLE;
