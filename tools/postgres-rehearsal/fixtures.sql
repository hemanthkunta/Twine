-- Synthetic records only. Key-shaped values are placeholders, not usable keys.
INSERT INTO users(id,display_name) VALUES ('v','Peer'),('w','Applicant'),('x','Former member');
INSERT INTO user_sessions(id,user_id,device_name,device_type) VALUES ('s','u','Laptop','web');
INSERT INTO identity_keys(user_id,public_key) VALUES ('u','AQ==');
INSERT INTO signed_prekeys(user_id,device_id,pre_key_id,public_key,signature) VALUES ('u',1,1,'Ag==','Aw==');
INSERT INTO one_time_prekeys(user_id,device_id,pre_key_id,public_key,consumed_at)
  VALUES ('u',1,2,'BA==','2026-01-01 00:00:00');
INSERT INTO push_subscriptions(id,user_id,endpoint,p256dh,auth)
  VALUES ('sub','u','https://example.invalid/push','BQ==','Bg==');
INSERT INTO pre_key_bundles(user_id,device_id,registration_id,identity_key,signed_pre_key_id,
  signed_pre_key_public,signed_pre_key_signature,pre_key_id,pre_key_public)
  VALUES ('u',1,1,'AQ==',1,'Ag==','Aw==',2,'BA==');
UPDATE chats SET type='GROUP' WHERE id='c';
INSERT INTO chat_members(id,chat_id,user_id) VALUES ('cm2','c','v');
INSERT INTO group_sender_keys(id,chat_id,sender_id,recipient_id,wrapped_key,sender_device_id,signature)
  VALUES ('wrap','c','u','v','Bw==',1,'CA==');
INSERT INTO chat_bans(id,chat_id,user_id) VALUES ('ban','c','x');
INSERT INTO group_invites(digest,chat_id,expires) VALUES ('invite','c',unixepoch()+86400);
INSERT INTO join_requests(digest,applicant) VALUES ('invite','w');
INSERT INTO scheduled_messages(id,chat_id,sender_id,content_text,scheduled_at)
  VALUES ('later','c','u','test','2099-01-01 00:00:00');
INSERT INTO message_reactions(id,message_id,user_id,emoji) VALUES ('react','m','v','👍');
INSERT INTO pinned_messages(chat_id,message_id,pinned_by) VALUES ('c','m','u');
INSERT INTO blocked_users(id,user_id,blocked_user_id) VALUES ('block','u','x');
INSERT INTO polls(id,question) VALUES ('poll','Test?');
INSERT INTO poll_options(id,poll_id,position,text) VALUES ('opt','poll',0,'Yes');
INSERT INTO poll_votes(poll_id,option_id,user_id) VALUES ('poll','opt','v');
INSERT INTO outbox_queue(id,chat_id,sender_id,recipient_user_id,message_id,temp_id,payload_json)
  VALUES ('pending','c','u','v','m','tmp','{"test":true}');
INSERT INTO device_sync_state(id,user_id,device_id,last_acked_seq,last_delivered_message_id)
  VALUES ('sync','u','1',17,'m');
INSERT INTO messages(id,chat_id,sender_id,ciphertext_payload,reply_to_message_id)
  VALUES ('reply','c','u','Ag==','m');
INSERT INTO group_slow_mode(chat_id,seconds) VALUES ('c',3600);
