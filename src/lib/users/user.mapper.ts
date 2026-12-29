import type { IUser } from '@/models/user.model';
import type { AdminUserDto, UserPublicDto } from '@/types/api';

export function toUserPublicDto(user: IUser): UserPublicDto {
  return {
    id: user._id.toString(),
    name: user.name,
    email: user.email,
    role: user.role,
    accountStatus: user.accountStatus,
    emailVerified: user.emailVerified,
    fitnessLevel: user.fitnessLevel,
    preferredEnvironment: user.preferredEnvironment,
    weeklyGoalSessions: user.weeklyGoalSessions,
    createdAt: user.createdAt.toISOString(),
  };
}

export function toAdminUserDto(user: IUser): AdminUserDto {
  return {
    ...toUserPublicDto(user),
    passwordChangedAt: user.passwordChangedAt ? user.passwordChangedAt.toISOString() : null,
    updatedAt: user.updatedAt.toISOString(),
  };
}
