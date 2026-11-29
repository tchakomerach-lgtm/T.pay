-- 153: expose the guarded revocation entry point to the application DB role.
-- Authorization remains enforced inside the SECURITY DEFINER function by transaction-local actor scope.
GRANT EXECUTE ON FUNCTION public.tpay_revoke_community_tontine_mf_staff_access(uuid,uuid,uuid,uuid,uuid) TO PUBLIC;
