-- Per-store Invoice OCR subscriptions ($100/month each).

ALTER TABLE stores ADD COLUMN IF NOT EXISTS stripe_subscription_id TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS stripe_customer_id TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS subscription_status TEXT NOT NULL DEFAULT 'none';
ALTER TABLE stores ADD COLUMN IF NOT EXISTS current_period_end TIMESTAMPTZ;

ALTER TABLE stores DROP CONSTRAINT IF EXISTS stores_subscription_status_check;
ALTER TABLE stores ADD CONSTRAINT stores_subscription_status_check
  CHECK (subscription_status IN ('none', 'incomplete', 'active', 'past_due', 'canceled'));

CREATE UNIQUE INDEX IF NOT EXISTS stores_stripe_subscription_id_uidx
  ON stores (stripe_subscription_id)
  WHERE stripe_subscription_id IS NOT NULL;

-- Previously billed organizations keep access on their first store.
UPDATE stores s
SET
  subscription_status = src.status,
  stripe_subscription_id = COALESCE(s.stripe_subscription_id, src.stripe_subscription_id),
  stripe_customer_id = COALESCE(s.stripe_customer_id, src.stripe_customer_id),
  current_period_end = COALESCE(s.current_period_end, src.billing_cycle_end)
FROM (
  SELECT DISTINCT ON (o.id)
    o.id AS organization_id,
    o.stripe_customer_id,
    CASE
      WHEN os.status = 'active' OR o.subscription_status = 'active' THEN 'active'
      ELSE COALESCE(os.status, o.subscription_status, 'none')
    END AS status,
    os.stripe_subscription_id,
    os.billing_cycle_end
  FROM organizations o
  LEFT JOIN org_subscriptions os ON os.organization_id = o.id
  WHERE o.subscription_status IN ('active', 'past_due', 'incomplete')
     OR os.status IN ('active', 'past_due', 'incomplete')
  ORDER BY o.id, os.created_at DESC NULLS LAST
) src
WHERE s.organization_id = src.organization_id
  AND s.subscription_status = 'none'
  AND s.id = (
    SELECT MIN(id) FROM stores WHERE organization_id = src.organization_id
  );
