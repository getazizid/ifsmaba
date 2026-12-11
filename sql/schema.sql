CREATE TABLE IF NOT EXISTS admins (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS students (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  nisn CHAR(10) NOT NULL UNIQUE,
  name VARCHAR(120) NOT NULL,
  class_name VARCHAR(60) NOT NULL,
  gender CHAR(1) DEFAULT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  password_hash VARCHAR(255) DEFAULT NULL,
  INDEX class_name_idx (class_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS assignments (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  title VARCHAR(150) NOT NULL,
  description TEXT NOT NULL,
  class_name VARCHAR(60) DEFAULT NULL,
  due_at DATETIME DEFAULT NULL,
  submission_mode VARCHAR(20) NOT NULL DEFAULT 'image_or_note',
  published TINYINT(1) NOT NULL DEFAULT 0,
  INDEX published_class_idx (published, class_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS submissions (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  assignment_id INT UNSIGNED NOT NULL,
  student_id INT UNSIGNED NOT NULL,
  note VARCHAR(1000) NOT NULL DEFAULT '',
  drive_id VARCHAR(200) DEFAULT NULL,
  image_type VARCHAR(30) DEFAULT NULL,
  submitted_at DATETIME NOT NULL,
  UNIQUE KEY assignment_student (assignment_id, student_id),
  CONSTRAINT submissions_assignment FOREIGN KEY (assignment_id) REFERENCES assignments (id),
  CONSTRAINT submissions_student FOREIGN KEY (student_id) REFERENCES students (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS submission_images (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  submission_id INT UNSIGNED NOT NULL,
  drive_id VARCHAR(200) NOT NULL,
  image_type VARCHAR(30) NOT NULL,
  sort_order SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  INDEX submission_order_idx (submission_id, sort_order, id),
  CONSTRAINT submission_images_submission FOREIGN KEY (submission_id) REFERENCES submissions (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS grade_config (
  id TINYINT UNSIGNED PRIMARY KEY
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO grade_config (id) VALUES (1);

CREATE TABLE IF NOT EXISTS grade_components (
  id INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL,
  class_name VARCHAR(60) NOT NULL DEFAULT '',
  weight DECIMAL(5,2) NOT NULL,
  assignment_id INT UNSIGNED DEFAULT NULL,
  UNIQUE KEY component_name_class (class_name, name),
  UNIQUE KEY component_assignment_class (assignment_id, class_name),
  CONSTRAINT components_assignment FOREIGN KEY (assignment_id) REFERENCES assignments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS scores (
  student_id INT UNSIGNED NOT NULL,
  component_id INT UNSIGNED NOT NULL,
  score DECIMAL(5,2) NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (student_id, component_id),
  CONSTRAINT scores_student FOREIGN KEY (student_id) REFERENCES students (id),
  CONSTRAINT scores_component FOREIGN KEY (component_id) REFERENCES grade_components (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS web_sessions (
  sid VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  expires BIGINT UNSIGNED NOT NULL,
  data MEDIUMTEXT NOT NULL,
  INDEX expires_idx (expires)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS drive_cleanup (
  drive_id VARCHAR(200) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  retry_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX retry_at_idx (retry_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
