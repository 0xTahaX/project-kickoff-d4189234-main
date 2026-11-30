// این انواع مرز داده‌های احراز هویت را مشخص می‌کنند و جزئیات Prisma را از منطق دامنه جدا نگه می‌دارند.
// شناسهٔ ورود نام کاربری است؛ ایمیل و گذرواژه اختیاری‌اند تا ورود Google در آینده بدون شکستن مدل اضافه شود.
export interface User {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  email: string | null;
  passwordHash: string | null;
  passwordSalt: string | null;
  preferredLanguage: string;
  primaryCurrency: string;
  displayName?: string | null;
  phone?: string | null;
  country?: string | null;
  city?: string | null;
  dateOfBirth?: Date | null;
  maritalStatus?: string | null;
  isParent?: boolean | null;
  childrenCount?: number | null;
  calendar?: string;
  timeZone?: string;
  theme?: string;
  role?: "USER" | "ADMIN";
  onboardingStep?: number;
  onboardingCompletedAt?: Date | null;
  acceptedTermsAt: Date;
  createdAt: Date;
}

export interface NewUser {
  id: string;
  username: string;
  firstName: string;
  lastName: string;
  email: string | null;
  passwordHash: string;
  passwordSalt: string;
  acceptedTermsAt: Date;
}

export interface Session {
  tokenHash: string;
  userId: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  userAgent: string;
}

export interface NewSession {
  tokenHash: string;
  userId: string;
  createdAt: Date;
  expiresAt: Date;
  userAgent: string;
}

export interface ProfileUpdate {
  firstName?: string;
  lastName?: string;
  preferredLanguage?: string;
  primaryCurrency?: string;
  displayName?: string | null;
  phone?: string | null;
  country?: string | null;
  city?: string | null;
  dateOfBirth?: Date | null;
  maritalStatus?: string | null;
  isParent?: boolean | null;
  childrenCount?: number | null;
  calendar?: string;
  timeZone?: string;
  theme?: string;
  onboardingStep?: number;
  onboardingCompletedAt?: Date | null;
}

export interface PasswordCredential {
  passwordHash: string;
  passwordSalt: string;
}

export interface SessionSummary {
  tokenHash: string;
  createdAt: Date;
  lastSeenAt: Date;
  userAgent: string;
}

// این contract اجازه می‌دهد مسیرهای HTTP بدون اتصال واقعی به PostgreSQL نیز تست شوند.
export interface AuthRepository {
  createUser(user: NewUser): Promise<User>;
  findUserByUsername(username: string): Promise<User | null>;
  findUserByEmail(email: string): Promise<User | null>;
  findUserById(id: string): Promise<User | null>;
  updateProfile(id: string, update: ProfileUpdate): Promise<User>;
  createSession(session: NewSession): Promise<void>;
  findActiveSession(tokenHash: string, now: Date): Promise<{ session: Session; user: User } | null>;
  touchSession(tokenHash: string, lastSeenAt: Date): Promise<void>;
  listSessions(userId: string, now: Date): Promise<SessionSummary[]>;
  deleteSession(tokenHash: string): Promise<void>;
  deleteSessionsForUser(userId: string): Promise<void>;
  deleteOtherSessions(userId: string, currentTokenHash: string): Promise<void>;
  createPasswordReset(tokenHash: string, userId: string, expiresAt: Date): Promise<void>;
  deletePasswordReset(tokenHash: string): Promise<void>;
  // توکن را اتمیک مصرف می‌کند؛ true یعنی همین فراخوانی برنده شد و گذرواژه تغییر کرد.
  consumePasswordReset(
    tokenHash: string,
    now: Date,
    credential: PasswordCredential,
  ): Promise<boolean>;
  changePassword(
    userId: string,
    credential: PasswordCredential,
    currentTokenHash: string,
  ): Promise<void>;
  deleteUser(userId: string): Promise<void>;
  deleteExpired(now: Date): Promise<void>;
  // تغییر ارز اصلی وقتی حساب/تراکنش ثبت شده باشد مجاز نیست تا دفتر تک‌ارزی بماند.
  hasLedgerEntries(userId: string): Promise<boolean>;
}
