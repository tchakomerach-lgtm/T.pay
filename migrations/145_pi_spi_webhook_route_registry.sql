-- 145: private, cross-tenant PI-SPI webhook routing directory.
-- The directory stores only keyed digests. Access is through narrowly scoped SECURITY DEFINER
-- functions and a pre-provisioned runtime group; tenant business tables remain FORCE RLS.
DO $$
BEGIN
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
END;
$$;

CREATE TABLE IF NOT EXISTS public.pi_spi_webhook_route_registry (
  route_key_version text NOT NULL CHECK (route_key_version ~ '^[A-Za-z0-9_-]{1,32}$'),
  route_key_hmac char(64) NOT NULL CHECK (route_key_hmac ~ '^[a-f0-9]{64}$'),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (route_key_version, route_key_hmac)
);

REVOKE ALL ON public.pi_spi_webhook_route_registry FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO tpay_pi_spi_route_access;

CREATE OR REPLACE FUNCTION public.register_pi_spi_webhook_route(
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
BEGIN
  IF NOT pg_has_role(session_user, 'tpay_pi_spi_route_access', 'MEMBER') THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_ACCESS_FORBIDDEN' USING ERRCODE = '42501';
  END IF;
  IF p_route_key_version IS NULL OR p_route_key_hmac IS NULL
     OR p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version IS NULL OR p_route_key_hmac IS NULL
     OR p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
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
    SELECT DISTINCT route.organization_id
    FROM public.pi_spi_webhook_route_registry AS route
    ORDER BY route.organization_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_pi_spi_webhook_route_organizations() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.list_pi_spi_webhook_route_organizations() TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';
COMMENT ON FUNCTION public.list_pi_spi_webhook_route_organizations() IS
  'Returns distinct organizations with PI-SPI routes to a trusted worker scheduler; requires tpay_pi_spi_route_access.';

     OR p_route_key_hmac !~ '^[a-f0-9]{64}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_route_key_hmac !~ '^[a-f0-9]{64}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_route_key_hmac !~ '^[a-f0-9]{64}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';
 THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_route_key_hmac !~ '^[a-f0-9]{64}
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';

     OR p_organization_id IS NULL THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.pi_spi_webhook_route_registry(route_key_version, route_key_hmac, organization_id)
  VALUES (p_route_key_version, p_route_key_hmac, p_organization_id)
  ON CONFLICT (route_key_version, route_key_hmac) DO NOTHING;

  SELECT organization_id INTO registered_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;

  IF registered_organization IS DISTINCT FROM p_organization_id THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_COLLISION' USING ERRCODE = '23505';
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
  IF p_route_key_version !~ '^[A-Za-z0-9_-]{1,32}$'
     OR p_route_key_hmac !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'PI_SPI_ROUTE_INPUT_INVALID' USING ERRCODE = '22023';
  END IF;

  SELECT organization_id INTO resolved_organization
  FROM public.pi_spi_webhook_route_registry
  WHERE route_key_version = p_route_key_version
    AND route_key_hmac = p_route_key_hmac;
  RETURN resolved_organization;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) TO tpay_pi_spi_route_access;
GRANT EXECUTE ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) TO tpay_pi_spi_route_access;

COMMENT ON TABLE public.pi_spi_webhook_route_registry IS
  'Private cross-tenant webhook routing directory. Stores only HMAC route digests; direct table access is denied.';
COMMENT ON FUNCTION public.register_pi_spi_webhook_route(text, text, uuid) IS
  'Registers participant/transaction routing atomically with a payment attempt. Requires membership in tpay_pi_spi_route_access.';
COMMENT ON FUNCTION public.resolve_pi_spi_webhook_organization(text, text) IS
  'Resolves one organization from an HMAC route digest. Requires membership in tpay_pi_spi_route_access; no raw provider identifiers are stored.';
