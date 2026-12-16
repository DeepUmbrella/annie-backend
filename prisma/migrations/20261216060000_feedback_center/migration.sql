BEGIN;
-- Leave historical rows out of the notification queue.
ALTER TABLE "feedback"
  ADD COLUMN "app" TEXT NOT NULL DEFAULT 'portal',
  ADD COLUMN "category" TEXT NOT NULL DEFAULT 'other',
  ADD COLUMN "notify_at" TIMESTAMP(3),
  ADD COLUMN "notify_attempts" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "feedback_user_id_created_at_idx" ON "feedback"("user_id", "created_at");
CREATE INDEX "feedback_status_created_at_idx" ON "feedback"("status", "created_at");
CREATE INDEX "feedback_notify_at_idx" ON "feedback"("notify_at");

CREATE TABLE "feedback_replies" (
  "id" TEXT PRIMARY KEY,
  "feedback_id" TEXT NOT NULL REFERENCES "feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "author_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "message" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "feedback_replies_feedback_id_created_at_idx" ON "feedback_replies"("feedback_id", "created_at");

-- A verified sign-in can insert the initial row. A handoff updates it in place.
CREATE TABLE "feedback_owner" (
  "id" INTEGER PRIMARY KEY DEFAULT 1 CHECK ("id" = 1),
  "user_id" TEXT NOT NULL REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  "successor_id" TEXT REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  "expires_at" TIMESTAMP(3),
  CHECK ("user_id" <> "successor_id")
);
CREATE UNIQUE INDEX "feedback_owner_user_id_key" ON "feedback_owner"("user_id");
CREATE UNIQUE INDEX "feedback_owner_successor_id_key" ON "feedback_owner"("successor_id");
COMMIT;
