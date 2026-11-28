CREATE TABLE IF NOT EXISTS ProductVariant (
  id TEXT PRIMARY KEY NOT NULL,
  productId TEXT NOT NULL,
  ml INTEGER NOT NULL,
  price DECIMAL NOT NULL,
  costUsd DECIMAL,
  stock INTEGER NOT NULL DEFAULT 0,
  visible BOOLEAN NOT NULL DEFAULT 1,
  createdAt DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME NOT NULL,
  FOREIGN KEY (productId) REFERENCES Product(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS ProductVariant_productId_ml_key ON ProductVariant(productId, ml);
CREATE INDEX IF NOT EXISTS ProductVariant_productId_visible_idx ON ProductVariant(productId, visible);

ALTER TABLE CartItem ADD COLUMN variantId TEXT;
CREATE INDEX IF NOT EXISTS CartItem_variantId_idx ON CartItem(variantId);

ALTER TABLE ReservationItem ADD COLUMN variantId TEXT;
ALTER TABLE ReservationItem ADD COLUMN variantMl INTEGER;
CREATE INDEX IF NOT EXISTS ReservationItem_variantId_idx ON ReservationItem(variantId);
