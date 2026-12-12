//! SQLite is authoritative after an atomic, one-time legacy import.
//! Password hashes retain their fixed-cost Argon2id policy; no plaintext secrets.
use crate::{
    admin::{AdminDocument, parse_credentials},
    auth::{
        Invite, InviteFile, InviteStore, MAX_ADMINISTRATORS, MAX_INVITE_FILE_BYTES, MAX_USERS,
        MAX_USERS_FILE_BYTES, User,
    },
    config::Config,
    rtc::TransportConfig,
};
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use std::{
    collections::HashMap,
    fs::{File, OpenOptions},
    io::Read,
    os::unix::fs::OpenOptionsExt,
    path::{Path, PathBuf},
    time::Duration,
};

pub(crate) const ADMINISTRATOR_COMMIT_ERROR: &str = "could not commit administrator change";

fn sql<T>(result: rusqlite::Result<T>) -> Result<T, &'static str> {
    result.map_err(|_| "SQLite operation failed; check database integrity and volume permissions")
}

#[derive(Clone)]
pub struct Database {
    path: PathBuf,
}

impl Database {
    pub fn existing(path: PathBuf) -> Result<Self, &'static str> {
        if !path.is_file() {
            return Err("SQLite database does not exist");
        }
        let database = Self { path };
        let connection = database.connect()?;
        let version: u32 =
            sql(connection.pragma_query_value(None, "user_version", |row| row.get(0)))?;
        if version != 4 {
            return Err("unsupported SQLite schema version");
        }
        Ok(database)
    }

    fn connect(&self) -> Result<Connection, &'static str> {
        // Create with restrictive permissions before SQLite opens it. Existing
        // corrupt files are never replaced or reseeded.
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&self.path);
        if let Err(error) = file
            && error.kind() != std::io::ErrorKind::AlreadyExists
        {
            return Err("cannot create SQLite database");
        }
        let connection = sql(Connection::open(&self.path))?;
        sql(connection.busy_timeout(Duration::from_secs(2)))?;
        sql(connection.execute_batch("PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL;"))?;
        Ok(connection)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn open(
        path: PathBuf,
        lookup: impl Fn(&str) -> Option<String>,
    ) -> Result<Self, &'static str> {
        let database = Self { path };
        let mut connection = database.connect()?;
        let transaction =
            sql(connection.transaction_with_behavior(TransactionBehavior::Immediate))?;
        let version: u32 =
            sql(transaction.pragma_query_value(None, "user_version", |row| row.get(0)))?;
        if version == 0 {
            let legacy_path = lookup("DASS_ADMIN_DATA_FILE")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("/var/lib/dass/policy.json"));

            let seed = lookup("DASS_USERS");
            let invite_path = lookup("DASS_INVITE_FILE");
            if seed.is_some() && invite_path.is_some() {
                return Err("configure only one account or invite seed");
            }
            let legacy = read_optional(&legacy_path, MAX_USERS_FILE_BYTES + 32_768)?;
            if legacy.is_some() && invite_path.is_some() {
                return Err("cannot combine persisted account policy with invite mode");
            }
            let document: AdminDocument = if let Some(bytes) = legacy {
                serde_json::from_slice(&bytes).map_err(|_| "invalid legacy account policy")?
            } else if let Some(seed) = seed {
                if seed.len() > MAX_USERS_FILE_BYTES {
                    return Err("account seed too large");
                }
                serde_json::from_str(&seed).map_err(|_| "invalid account seed")?
            } else {
                AdminDocument::empty()
            };
            document.store()?;
            let invites = if let Some(path) = invite_path {
                let bytes = read_optional(Path::new(&path), MAX_INVITE_FILE_BYTES)?
                    .ok_or("missing invite seed")?;
                InviteStore::from_bytes(&bytes)?;
                Some(
                    serde_json::from_slice::<InviteFile>(&bytes)
                        .map_err(|_| "invalid invite seed")?
                        .invites,
                )
            } else {
                None
            };
            let admins = match lookup("DASS_ADMIN_USERS") {
                Some(value) if !value.is_empty() => parse_credentials(&value)?,
                _ => HashMap::new(),
            };
            if invites.is_some() && !admins.is_empty() {
                return Err("admin panel requires account mode");
            }
            sql(transaction.execute_batch(include_str!("migrations/001_initial.sql")))?;
            sql(transaction.execute(
                "INSERT INTO metadata VALUES ('auth_mode', ?1)",
                [if invites.is_some() {
                    "invites"
                } else {
                    "accounts"
                }],
            ))?;
            for user in &document.users {
                insert_user(&transaction, user)?;
            }
            for invite in invites.unwrap_or_default() {
                sql(transaction.execute(
                    "INSERT INTO invites VALUES (?1, ?2, ?3)",
                    params![invite.invite_id, invite.password_hash, invite.display_name],
                ))?;
            }
            for (username, hash) in admins {
                sql(transaction.execute(
                    "INSERT INTO administrators VALUES (?1, ?2)",
                    params![username, hash],
                ))?;
            }
            sql(transaction.pragma_update(None, "user_version", 1))?;
        } else if !(1..=4).contains(&version) {
            return Err("unsupported SQLite schema version");
        }
        if version <= 1 {
            sql(transaction
                .execute_batch(include_str!("migrations/002_administrator_management.sql")))?;
            let mode: String = sql(transaction.query_row(
                "SELECT value FROM metadata WHERE name='auth_mode'",
                [],
                |row| row.get(0),
            ))?;
            let count: i64 =
                sql(transaction
                    .query_row("SELECT count(*) FROM administrators", [], |row| row.get(0)))?;
            if mode == "accounts" && count == 0 {
                let administrator = crate::auth::bootstrap_administrator()?;
                sql(transaction.execute("INSERT INTO administrators (username, password_hash, must_change_password) VALUES (?1, ?2, 1)", params![administrator.username, administrator.password_hash]))?;
            }
            sql(transaction.pragma_update(None, "user_version", 2))?;
        }
        if version <= 2 {
            migrate_unified_users(&transaction)?;
        }
        if version <= 3 {
            // Resource limits are compiled in; the settings table that held
            // operator-configurable copies is dropped without touching
            // accounts or metadata.
            sql(transaction.execute_batch(include_str!("migrations/004_drop_settings.sql")))?;
            sql(transaction.pragma_update(None, "user_version", 4))?;
        }
        sql(transaction.commit())?;
        // Validate persisted data too; never revive environment seeds on failure.
        database.document()?.store()?;
        database.store()?;
        database.credentials()?;
        Ok(database)
    }

    pub fn config(&self) -> Result<Config, &'static str> {
        // Deployment inputs (TLS paths, listen address, account-source
        // selection) come from the environment; resource limits are
        // compiled-in constants in `Config`. The credential store always
        // comes from SQLite, so the account source is faked here only to
        // select/validate the authentication mode.
        fn lookup(name: &str) -> Option<String> {
            match name {
                "DASS_USERS" => Some(r#"{"version":2,"users":[]}"#.into()),
                "DASS_INVITE_FILE" => None,
                _ => std::env::var(name).ok(),
            }
        }
        let config = Config::from_lookup(lookup)?;
        TransportConfig::from_lookup(config.tls.is_some(), lookup)?;
        Ok(config)
    }

    pub fn document(&self) -> Result<AdminDocument, &'static str> {
        let connection = self.connect()?;
        let users = read_users(
            &connection,
            "SELECT username, password_hash, display_name FROM users
             WHERE is_admin=0 ORDER BY username LIMIT ?1",
            MAX_USERS,
        )?;
        let document = AdminDocument::from_users(users);
        document.store()?;
        Ok(document)
    }

    pub fn save_document(&self, document: &AdminDocument) -> Result<(), &'static str> {
        document.store()?;
        let mut connection = self.connect()?;
        let transaction =
            sql(connection.transaction_with_behavior(TransactionBehavior::Immediate))?;
        sql(transaction.execute("DELETE FROM users WHERE is_admin=0", []))?;
        for user in &document.users {
            sql(transaction.execute(
                "INSERT INTO users (username, password_hash, display_name) VALUES (?1, ?2, ?3)",
                params![user.username, user.password_hash, user.display_name],
            ))?;
        }
        sql(transaction.commit())
    }

    pub fn store(&self) -> Result<InviteStore, &'static str> {
        let connection = self.connect()?;
        let mode: String = sql(connection.query_row(
            "SELECT value FROM metadata WHERE name='auth_mode'",
            [],
            |row| row.get(0),
        ))?;
        match mode.as_str() {
            "accounts" => InviteStore::from_account_rows(read_users(
                &connection,
                "SELECT username, password_hash, display_name FROM users
                 WHERE must_change_password=0 LIMIT ?1",
                MAX_USERS + MAX_ADMINISTRATORS,
            )?),
            "invites" => {
                let mut statement = sql(connection.prepare(
                    "SELECT invite_id, password_hash, display_name FROM invites LIMIT 257",
                ))?;
                let rows = sql(statement.query_map([], |row| {
                    Ok(Invite {
                        invite_id: row.get(0)?,
                        password_hash: row.get(1)?,
                        display_name: row.get(2)?,
                    })
                }))?;
                let bytes = serde_json::to_vec(&InviteFile {
                    version: 2,
                    invites: sql(rows.collect())?,
                })
                .map_err(|_| "invalid stored invites")?;
                InviteStore::from_bytes(&bytes)
            }
            _ => Err("invalid stored authentication mode"),
        }
    }

    pub fn credentials(&self) -> Result<HashMap<String, String>, &'static str> {
        let connection = self.connect()?;
        let mut statement = sql(connection
            .prepare("SELECT username, password_hash FROM users WHERE is_admin=1 LIMIT ?1"))?;
        let rows = sql(statement.query_map([MAX_ADMINISTRATORS as i64 + 1], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        }))?;
        let pairs: Vec<_> = sql(rows.collect())?;
        if pairs.is_empty() {
            return Ok(HashMap::new());
        }
        parse_credentials(
            &pairs
                .into_iter()
                .map(|(name, hash)| format!("{name}:{hash}"))
                .collect::<Vec<_>>()
                .join(";"),
        )
    }

    /// Offline provisioning. Stop the backend before using these operations.
    pub fn provision(&self, user: User, administrator: bool) -> Result<(), &'static str> {
        let mut connection = self.connect()?;
        let transaction =
            sql(connection.transaction_with_behavior(TransactionBehavior::Immediate))?;
        let mode: String = sql(transaction.query_row(
            "SELECT value FROM metadata WHERE name='auth_mode'",
            [],
            |row| row.get(0),
        ))?;
        if mode != "accounts" {
            return Err("provisioning requires account mode");
        }
        if administrator {
            parse_credentials(&format!("{}:{}", user.username, user.password_hash))?;
            save_admin(&transaction, &user)?;
        } else {
            AdminDocument::from_users(vec![user.clone()]).store()?;
            let changed = sql(transaction.execute(
                "INSERT INTO users (username, password_hash, display_name) VALUES (?1, ?2, ?3)
                 ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,
                 display_name=excluded.display_name WHERE users.is_admin=0",
                params![user.username, user.password_hash, user.display_name],
            ))?;
            if changed == 0 {
                return Err("administrator passwords must be changed with set-admin");
            }
            check_user_limit(&transaction)?;
        }
        sql(transaction.commit())
    }

    pub fn administrator(&self, username: &str) -> Result<Option<(String, bool)>, &'static str> {
        let connection = self.connect()?;
        sql(connection
            .query_row(
                "SELECT password_hash, must_change_password FROM users WHERE username=?1 AND is_admin=1",
                [username],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional())
    }

    pub(crate) fn web_account(
        &self,
        username: &str,
    ) -> Result<Option<(String, bool, bool)>, &'static str> {
        let connection = self.connect()?;
        sql(connection
            .query_row(
                "SELECT password_hash, is_admin, must_change_password FROM users WHERE username=?1",
                [username],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )
            .optional())
    }

    pub fn administrators(&self) -> Result<Vec<(String, bool)>, &'static str> {
        let connection = self.connect()?;
        let mut statement = sql(connection.prepare(
            "SELECT username, must_change_password FROM users WHERE is_admin=1 ORDER BY username LIMIT ?1",
        ))?;
        let rows = sql(statement.query_map([MAX_ADMINISTRATORS as i64 + 1], |row| {
            Ok((row.get(0)?, row.get(1)?))
        }))?;
        let administrators: Vec<_> = sql(rows.collect())?;
        if administrators.len() > MAX_ADMINISTRATORS {
            return Err("administrator limit exceeded");
        }
        Ok(administrators)
    }

    /// Actor/hash checks and last-administrator protection share the mutation's
    /// write transaction, including concurrent requests and self-removal.
    pub fn edit_administrator(
        &self,
        actor: &str,
        actor_hash: &str,
        username: &str,
        password: Option<&str>,
    ) -> Result<(), &'static str> {
        if !crate::auth::valid_identifier(username) {
            return Err("invalid administrator username");
        }
        let replacement = password
            .map(|password| crate::auth::create_user(username.into(), password, None))
            .transpose()?;
        let mut connection = self.connect()?;
        let transaction =
            sql(connection.transaction_with_behavior(TransactionBehavior::Immediate))?;
        let record: Option<(String, bool)> = sql(transaction
            .query_row(
                "SELECT password_hash, must_change_password FROM users WHERE username=?1 AND is_admin=1",
                [actor],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional())?;
        let Some((current_hash, must_change)) = record else {
            return Err("administrator authorization changed; sign in again");
        };
        if current_hash != actor_hash {
            return Err("administrator authorization changed; sign in again");
        }
        if must_change && (username != actor || replacement.is_none()) {
            return Err("change your initial administrator password first");
        }
        if let Some(user) = replacement {
            save_admin(&transaction, &user)?;
        } else {
            if administrator_count(&transaction)? <= 1 {
                return Err("cannot remove the last administrator");
            }
            // Never turn an unfinished bootstrap credential into an active account.
            let removed = sql(transaction.execute(
                "DELETE FROM users WHERE username=?1 AND is_admin=1 AND must_change_password=1",
                [username],
            ))?;
            let demoted = sql(transaction.execute(
                "UPDATE users SET is_admin=0 WHERE username=?1 AND is_admin=1",
                [username],
            ))?;
            if removed + demoted == 0 {
                return Err("administrator not found");
            }
            check_user_limit(&transaction)?;
        }
        transaction.commit().map_err(|_| ADMINISTRATOR_COMMIT_ERROR)
    }
}

fn read_users(
    connection: &Connection,
    query: &str,
    limit: usize,
) -> Result<Vec<User>, &'static str> {
    let mut statement = sql(connection.prepare(query))?;
    let rows = sql(statement.query_map([limit as i64 + 1], |row| {
        Ok(User {
            username: row.get(0)?,
            password_hash: row.get(1)?,
            display_name: row.get(2)?,
        })
    }))?;
    let users: Vec<_> = sql(rows.collect())?;
    if users.len() > limit {
        return Err("account limit reached");
    }
    Ok(users)
}

fn migrate_unified_users(transaction: &Transaction<'_>) -> Result<(), &'static str> {
    sql(transaction.execute_batch(include_str!("migrations/003_unified_users.sql")))?;
    let mut statement = sql(transaction.prepare(
        "SELECT username, password_hash, must_change_password FROM administrators ORDER BY username LIMIT ?1",
    ))?;
    let rows = sql(statement.query_map([MAX_ADMINISTRATORS as i64 + 1], |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, String>(1)?,
            row.get::<_, bool>(2)?,
        ))
    }))?;
    let administrators: Vec<_> = sql(rows.collect())?;
    drop(statement);
    if administrators.len() > MAX_ADMINISTRATORS {
        return Err("administrator limit exceeded");
    }
    let mut suffix = 0;
    for (mut username, password_hash, must_change_password) in administrators {
        if !crate::auth::valid_identifier(&username) {
            return Err("invalid stored administrator");
        }
        crate::auth::validated_hash(&password_hash)?;
        let in_users = |name: &str| {
            sql(transaction.query_row(
                "SELECT EXISTS(SELECT 1 FROM users WHERE username=?1)",
                [name],
                |row| row.get::<_, bool>(0),
            ))
        };
        if in_users(&username)? {
            loop {
                suffix += 1;
                username = format!("legacy-admin-{suffix}");
                let reserved = sql(transaction.query_row(
                    "SELECT EXISTS(SELECT 1 FROM administrators WHERE username=?1)",
                    [&username],
                    |row| row.get::<_, bool>(0),
                ))?;
                if !reserved && !in_users(&username)? {
                    break;
                }
            }
        }
        sql(transaction.execute(
            "INSERT INTO users (username, password_hash, is_admin, must_change_password)
             VALUES (?1, ?2, 1, ?3)",
            params![username, password_hash, must_change_password],
        ))?;
    }
    check_user_limit(transaction)?;
    InviteStore::from_account_rows(read_users(
        transaction,
        "SELECT username, password_hash, display_name FROM users LIMIT ?1",
        MAX_USERS + MAX_ADMINISTRATORS,
    )?)?;
    sql(transaction.execute("DROP TABLE administrators", []))?;
    sql(transaction.pragma_update(None, "user_version", 3))
}

fn administrator_count(connection: &Connection) -> Result<i64, &'static str> {
    sql(
        connection.query_row("SELECT count(*) FROM users WHERE is_admin=1", [], |row| {
            row.get(0)
        }),
    )
}

fn check_user_limit(connection: &Connection) -> Result<(), &'static str> {
    let count: i64 = sql(connection.query_row(
        "SELECT count(*) FROM users WHERE is_admin=0",
        [],
        |row| row.get(0),
    ))?;
    if count > MAX_USERS as i64 {
        return Err("account limit reached");
    }
    Ok(())
}

fn save_admin(transaction: &Transaction<'_>, user: &User) -> Result<(), &'static str> {
    sql(transaction.execute(
        "INSERT INTO users (username, password_hash, is_admin) VALUES (?1, ?2, 1)
         ON CONFLICT(username) DO UPDATE SET password_hash=excluded.password_hash,
         is_admin=1, must_change_password=0",
        params![user.username, user.password_hash],
    ))?;
    if administrator_count(transaction)? > MAX_ADMINISTRATORS as i64 {
        return Err("administrator limit reached");
    }
    Ok(())
}

fn insert_user(connection: &Connection, user: &User) -> Result<(), &'static str> {
    sql(connection.execute(
        "INSERT INTO users VALUES (?1, ?2, ?3)",
        params![user.username, user.password_hash, user.display_name],
    ))?;
    Ok(())
}

fn read_optional(path: &Path, maximum: usize) -> Result<Option<Vec<u8>>, &'static str> {
    let file = match File::open(path) {
        Ok(file) => file,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(_) => return Err("cannot open legacy configuration"),
    };
    let mut bytes = Vec::new();
    file.take((maximum + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|_| "cannot read legacy configuration")?;
    if bytes.len() > maximum {
        return Err("legacy configuration exceeds size limit");
    }
    Ok(Some(bytes))
}

#[cfg(test)]
#[path = "database_tests.rs"]
mod tests;
