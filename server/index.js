// ===== Core Imports =====
import express from 'express';
import bodyParser from 'body-parser';
import mongoose from 'mongoose';
import cors from 'cors';
import dotenv from 'dotenv';
import multer from 'multer';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import http from 'http';
import { Server as SocketServer } from 'socket.io';

// ===== Routes & Controllers =====
import authRoutes from './routes/auth.js';
import userRoutes from './routes/users.js';
import postRoutes from './routes/posts.js';
import chatRoutes from './routes/chat.js';
import videoRoutes from './routes/video.js';
import { register } from './controllers/auth.js';
import { createPost } from './controllers/posts.js';
import { verifyToken } from './middleware/auth.js';

// ===== Models =====
import User from './models/User.js';
import Post from './models/Post.js';
import Chat from './models/Chat.js';
import Message from './models/Message.js';

// ===== Sample Data =====
import { users, posts } from './data/index.js';

// ===== Load Environment Variables Early =====
const envFile = process.env.NODE_ENV === 'production'
  ? '.env.production'
  : '.env.development';

dotenv.config({ path: envFile });
console.log('Loaded EMAIL_USER:', process.env.EMAIL_USER);


// Validate required environment variables
const requiredEnv = ['MONGO_URI', 'CLIENT_URLS', 'EMAIL_USER', 'EMAIL_PASS'];
const missing = requiredEnv.filter((key) => !process.env[key]);

if (missing.length > 0) {
  console.error(`❌ Missing env variables: ${missing.join(', ')}`);
  process.exit(1);
}

const allowedOrigins = process.env.CLIENT_URLS.split(',').map((url) => url.trim());

// ===== App Setup =====
const app = express();
const server = http.createServer(app);

// ===== Socket.IO Setup =====
const io = new SocketServer(server, {
  cors: {
    origin: allowedOrigins,
    methods: ['GET', 'POST'],
    credentials: true
  }
});

// ===== Middleware =====
app.use(express.json());
app.use(helmet());
app.use(helmet.crossOriginResourcePolicy({ policy: 'cross-origin' }));
app.use(morgan('dev'));
app.use(bodyParser.json({ limit: '30mb', extended: true }));
app.use(bodyParser.urlencoded({ limit: '30mb', extended: true }));

// CORS Middleware
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true); // allow tools like Postman
    if (allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error(`Origin ${origin} not allowed by CORS`));
  },
  credentials: true
}));

// ===== Static Assets =====
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
app.use('/assets', express.static(path.join(__dirname, 'public/assets')));

// ===== File Upload Setup =====
const storage = multer.diskStorage({
  destination: (_, __, cb) => cb(null, 'public/assets'),
  filename: (_, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();

    // Sanitize and make URL-safe
    let baseName = path.basename(file.originalname, ext)
      .normalize('NFD') // split accented letters into basic + accent
      .replace(/[\u0300-\u036f]/g, '') // remove accents
      .replace(/[^a-zA-Z0-9]+/g, '-')  // replace non-alphanumeric with dash
      .replace(/-+/g, '-')              // collapse multiple dashes
      .replace(/^-|-$/g, '')            // trim leading/trailing dash
      .toLowerCase();

    cb(null, `${Date.now()}-${baseName}${ext}`);
  }
});

const upload = multer({ storage, limits: { fileSize: 5 * 1024 * 1024 } });


// ===== Routes =====
app.post('/auth/register', upload.single('picture'), (req, res, next) => {
  register(req, res).catch(next);
});
app.post('/posts', verifyToken, upload.single('picture'), (req, res, next) => {
  createPost(req, res).catch(next);
});

app.use('/auth', authRoutes);
app.use('/users', userRoutes);
app.use('/posts', postRoutes);
app.use('/chat', chatRoutes);
app.use('/video', videoRoutes);

// ===== Global Error Handler =====
app.use((err, req, res, _) => {
  console.error(err.stack);
  res.status(500).json({
    error: 'Something went wrong!',
    message: err.message
  });
});

// ===== MongoDB Connection & Server Start =====
const PORT = process.env.PORT || 6001;

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log('✅ Connected to MongoDB');
    server.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));

    // ===== Socket.IO Events =====
    io.on('connection', (socket) => {
      console.log('🔌 User connected:', socket.id);

      // Join video room
      socket.on('join_video_room', ({ userId, roomName }) => {
        socket.join(roomName);
        io.to(roomName).emit('user_joined', { userId });
      });

      // Personal room join
      socket.on('join', ({ userId }) => {
        socket.join(userId);
      });

      // Call events
      socket.on('call_user', ({ from, to, roomName }) => {
        io.to(to).emit('call_user', { from, roomName });
      });
      socket.on('accept_call', ({ from, to, roomName }) => {
        io.to(to).emit('call_accepted', { roomName });
      });
      socket.on('reject_call', ({ from, to }) => {
        io.to(to).emit('call_rejected');
      });

      // Video messages
      socket.on('send_video_message', ({ sender, roomName, message }) => {
        io.to(roomName).emit('receive_video_message', { sender, message });
      });

      // Text messages
      socket.on('send_message', async ({ sender, receiver, content }) => {
        const chat = await Chat.findOneAndUpdate(
          { participants: { $all: [sender, receiver] } },
          { $setOnInsert: { participants: [sender, receiver] } },
          { new: true, upsert: true }
        );

        const message = await Message.create({
          chatId: chat._id,
          sender,
          receiver,
          content
        });

        io.to(receiver).emit('receive_message', message);
      });

      socket.on('disconnect', () => {
        console.log('❌ User disconnected:', socket.id);
      });
    });
  })
  .catch((error) => {
    console.error('❌ MongoDB connection error:', error.message);
    process.exit(1);
  });

// ===== Optional: Seed Data =====
// mongoose.connection.once('open', async () => {
//   await User.insertMany(users);
//   await Post.insertMany(posts);
//   console.log('Database seeded successfully.');
// });
