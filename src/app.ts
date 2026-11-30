import cookieParser from 'cookie-parser';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { csrfProtection } from './middleware/csrfProtection';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { originCheck } from './middleware/originCheck';
import { createApiLimiter } from './middleware/rateLimit';
import { attendanceRouter } from './routes/attendance.routes';
import { auditRouter } from './routes/audit.routes';
import { authRouter } from './routes/auth.routes';
import { departmentRouter } from './routes/department.routes';
import { leaveRouter } from './routes/leave.routes';
import { reportRouter } from './routes/report.routes';
import { userRouter } from './routes/user.routes';

export const app = express();

// Behind Render's proxy we need the real client IP (rate limiting uses it).
if (env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

app.use(helmet());
app.use(cors({ origin: env.CORS_ORIGIN, credentials: true }));
app.use(createApiLimiter());
app.use(originCheck);
app.use(express.json({ limit: '10kb' }));
app.use(cookieParser());
app.use(csrfProtection);

app.get('/health', (_req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use('/auth', authRouter);
app.use('/attendance', attendanceRouter);
app.use('/departments', departmentRouter);
app.use('/leave', leaveRouter);
app.use('/audit-log', auditRouter);
app.use('/reports', reportRouter);
app.use('/users', userRouter);

app.use(notFoundHandler);
app.use(errorHandler);