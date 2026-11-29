-- Foods people searched for and couldn't find. One vote per person per food.
CREATE TABLE food_requests (
  key TEXT PRIMARY KEY,          -- normalised: "thepla"
  term TEXT NOT NULL,            -- as last typed: "Thepla"
  voters INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'added', 'dismissed')),
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE INDEX food_requests_rank ON food_requests(status, voters DESC);

-- voter = SHA-256 of a random id the app keeps on the phone (no account, no IP).
CREATE TABLE food_request_votes (
  key TEXT NOT NULL,
  voter TEXT NOT NULL,
  at INTEGER NOT NULL,
  PRIMARY KEY (key, voter)
);
CREATE INDEX food_request_votes_voter ON food_request_votes(voter, at);

-- Foods people shared, waiting for review.
CREATE TABLE food_submissions (
  id TEXT PRIMARY KEY,
  voter TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  body TEXT NOT NULL,            -- FoodSubmission JSON
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  review_note TEXT
);
CREATE INDEX food_submissions_status ON food_submissions(status, created_at);
CREATE INDEX food_submissions_voter ON food_submissions(voter, created_at);

-- Approved foods, downloaded by every app (GET /v1/foods/community).
CREATE TABLE community_foods (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,            -- CommunityFood JSON
  added_at INTEGER NOT NULL
);

CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
