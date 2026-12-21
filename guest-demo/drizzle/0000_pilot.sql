CREATE TABLE pilot (
 room TEXT NOT NULL, id TEXT NOT NULL, sender TEXT NOT NULL,
 body TEXT NOT NULL, created INTEGER NOT NULL, PRIMARY KEY(room,id)
);
--> statement-breakpoint
CREATE INDEX pilot_expiry ON pilot(created);
