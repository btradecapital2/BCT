-- Defense in depth: preserve historical REAL trading rows while preventing new REAL trade writes.
CREATE OR REPLACE FUNCTION "block_real_trading_writes"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."accountMode"::text = 'REAL'
     OR EXISTS (
       SELECT 1
       FROM "User"
       WHERE "id" = NEW."userId"
         AND "accountMode"::text = 'REAL'
     ) THEN
    RAISE EXCEPTION 'REAL trading writes are prohibited';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "block_real_order_writes" ON "Order";
CREATE TRIGGER "block_real_order_writes"
BEFORE INSERT OR UPDATE ON "Order"
FOR EACH ROW EXECUTE FUNCTION "block_real_trading_writes"();

DROP TRIGGER IF EXISTS "block_real_position_writes" ON "Position";
CREATE TRIGGER "block_real_position_writes"
BEFORE INSERT OR UPDATE ON "Position"
FOR EACH ROW EXECUTE FUNCTION "block_real_trading_writes"();

CREATE OR REPLACE FUNCTION "block_real_execution_writes"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW."accountMode"::text = 'REAL'
     OR EXISTS (
       SELECT 1
       FROM "Order" AS order_record
       JOIN "User" AS account_owner ON account_owner."id" = order_record."userId"
       WHERE order_record."id" = NEW."orderId"
         AND (
           order_record."accountMode"::text = 'REAL'
           OR account_owner."accountMode"::text = 'REAL'
         )
     ) THEN
    RAISE EXCEPTION 'REAL trading writes are prohibited';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "block_real_execution_writes" ON "Execution";
CREATE TRIGGER "block_real_execution_writes"
BEFORE INSERT OR UPDATE ON "Execution"
FOR EACH ROW EXECUTE FUNCTION "block_real_execution_writes"();

CREATE OR REPLACE FUNCTION "block_real_trade_ledger_writes"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  reference_value text;
  transaction_mode text;
BEGIN
  IF TG_TABLE_NAME = 'LedgerTransaction' THEN
    reference_value := upper(NEW."reference");
    transaction_mode := NEW."accountMode"::text;
  ELSE
    SELECT upper("reference"), "accountMode"::text
    INTO reference_value, transaction_mode
    FROM "LedgerTransaction"
    WHERE "id" = NEW."transactionId";

    IF NEW."accountMode"::text = 'REAL'
       AND (
         reference_value LIKE 'TRADE:%'
         OR reference_value LIKE 'REAL:SIMULATED_TRADE:%'
         OR reference_value LIKE 'REAL:POSITION_CLOSE%'
         OR reference_value LIKE 'REAL:LEGACY_POSITION_CLOSE:%'
         OR reference_value LIKE 'REAL:BTC:CONVERSION:%'
       ) THEN
      RAISE EXCEPTION 'REAL trading ledger writes are prohibited';
    END IF;
    RETURN NEW;
  END IF;

  IF transaction_mode = 'REAL'
     AND (
       reference_value LIKE 'TRADE:%'
       OR reference_value LIKE 'REAL:SIMULATED_TRADE:%'
       OR reference_value LIKE 'REAL:POSITION_CLOSE%'
       OR reference_value LIKE 'REAL:LEGACY_POSITION_CLOSE:%'
       OR reference_value LIKE 'REAL:BTC:CONVERSION:%'
     ) THEN
    RAISE EXCEPTION 'REAL trading ledger writes are prohibited';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "block_real_trade_transaction_writes" ON "LedgerTransaction";
CREATE TRIGGER "block_real_trade_transaction_writes"
BEFORE INSERT OR UPDATE ON "LedgerTransaction"
FOR EACH ROW EXECUTE FUNCTION "block_real_trade_ledger_writes"();

DROP TRIGGER IF EXISTS "block_real_trade_entry_writes" ON "LedgerEntry";
CREATE TRIGGER "block_real_trade_entry_writes"
BEFORE INSERT OR UPDATE ON "LedgerEntry"
FOR EACH ROW EXECUTE FUNCTION "block_real_trade_ledger_writes"();

CREATE OR REPLACE FUNCTION "block_real_day2_writes"()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM "User"
    WHERE "id" = NEW."userId" AND "accountMode"::text = 'REAL'
  ) THEN
    RAISE EXCEPTION 'REAL accounts cannot participate in trading replay';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS "block_real_day2_account_writes" ON "Day2Account";
CREATE TRIGGER "block_real_day2_account_writes"
BEFORE INSERT OR UPDATE ON "Day2Account"
FOR EACH ROW EXECUTE FUNCTION "block_real_day2_writes"();

DROP TRIGGER IF EXISTS "block_real_day2_order_writes" ON "Day2Order";
CREATE TRIGGER "block_real_day2_order_writes"
BEFORE INSERT OR UPDATE ON "Day2Order"
FOR EACH ROW EXECUTE FUNCTION "block_real_day2_writes"();

DROP TRIGGER IF EXISTS "block_real_day2_position_writes" ON "Day2Position";
CREATE TRIGGER "block_real_day2_position_writes"
BEFORE INSERT OR UPDATE ON "Day2Position"
FOR EACH ROW EXECUTE FUNCTION "block_real_day2_writes"();
