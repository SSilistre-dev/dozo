-- compat-shim(after v0.46.0): the last Dozo release predates the kind column. Keep its
-- service charges identifiable after upstream removes its own insert trigger.
CREATE FUNCTION dozo_service_kind() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.kind := 'paid_service';
  RETURN NEW;
END $$;
CREATE TRIGGER dozo_service_kind BEFORE INSERT ON model_credit_entries
  FOR EACH ROW WHEN (NEW.kind = 'model' AND NEW."callId" LIKE 'service:%')
  EXECUTE FUNCTION dozo_service_kind();
