-- Reference roles and permissions seed (compatible with Cloudflare D1)
-- Contains NO fabricated patient data, NO fake medications, and NO invented doctor registration IDs.

INSERT OR IGNORE INTO roles (id, code, label_fr, label_ar, label_en) VALUES
  ('role-doctor', 'DOCTOR', 'Médecin', 'طبيب', 'Doctor'),
  ('role-secretary', 'SECRETARY', 'Secrétaire médicale', 'كاتبة طبية', 'Medical Secretary'),
  ('role-admin', 'ADMINISTRATOR', 'Administrateur', 'مدير النظام', 'Administrator');

INSERT OR IGNORE INTO permissions (id, code, category, description) VALUES
  ('perm-patients-read', 'patients:read', 'patients', 'Consulter la liste et les informations administratives des patients'),
  ('perm-patients-write', 'patients:write', 'patients', 'Créer et modifier les fiches administratives patients'),
  ('perm-clinical-read', 'clinical:read', 'clinical', 'Accéder aux notes cliniques, diagnostics, antécédents et constantes'),
  ('perm-clinical-write', 'clinical:write', 'clinical', 'Créer, modifier et finaliser les consultations médicales'),
  ('perm-prescriptions-read', 'prescriptions:read', 'prescriptions', 'Consulter les ordonnances médicales'),
  ('perm-prescriptions-write', 'prescriptions:write', 'prescriptions', 'Créer, approuver et signer les ordonnances'),
  ('perm-appointments-manage', 'appointments:manage', 'appointments', 'Gérer les rendez-vous et la salle d''attente'),
  ('perm-exams-read', 'exams:read', 'exams', 'Consulter les examens de laboratoire et radiologie'),
  ('perm-exams-write', 'exams:write', 'exams', 'Demander et valider les interprétations d''examens'),
  ('perm-documents-manage', 'documents:manage', 'documents', 'Créer, imprimer et téléverser les documents autorisés'),
  ('perm-invoices-manage', 'invoices:manage', 'finance', 'Créer des factures et encaisser des paiements'),
  ('perm-finance-reports', 'finance:reports', 'finance', 'Consulter les rapports financiers et gérer les dépenses'),
  ('perm-inventory-manage', 'inventory:manage', 'inventory', 'Gérer le stock du cabinet et les fournisseurs'),
  ('perm-staff-manage', 'staff:manage', 'admin', 'Gérer les comptes utilisateurs et la matrice des permissions'),
  ('perm-settings-manage', 'settings:manage', 'admin', 'Modifier les paramètres du cabinet'),
  ('perm-audit-read', 'audit:read', 'security', 'Consulter les journaux d''audit et sauvegardes'),
  ('perm-backup-manage', 'backup:manage', 'security', 'Créer et restaurer des sauvegardes');
