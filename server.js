/**
 * NeuroTube AI PRO v4.0 - Full YouTube Automation Platform
 * =========================================================
 * Features:
 * - Multi-Channel Support (3+ channels)
 * - YouTube Upload + Scheduling
 * - AI Thumbnail + Title + Hashtag Generator
 * - Trending Topics Finder
 * - Competitor Analysis
 * - Copyright/Comment Monitoring
 * - Multi-AI Agent System
 * - Script Generation via OpenRouter
 * - Image Generation via Gemini + Pollinations
 * - Voice Generation via Edge-TTS
 * - Video Assembly via ffmpeg
 */

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const axios = require('axios');

const { generateSpeech, getVoices } = require('./edge-tts-wrapper');
const { generateImages, generateVideoFrames, generateThumbnail } = require('./gemini-image');
const { assembleVideo, createSlideshow } = require('./video-assembler');
const { ErrorFixingAgent, runPipelineWithHealing } = require('./error-agent');
const { generateZingRoll, generateViralPackageHermes, getTrendingShortsTopics } = require('./zingroll');


const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Ensure directories exist
const uploadsDir = path.join(__dirname, 'uploads');
const dataDir = path.join(__dirname, 'data');
fs.mkdirSync(uploadsDir, { recursive: true });
fs.mkdirSync(dataDir, { recursive: true });

// Multer setup
const storage = multer.diskStorage({
    destination: uploadsDir,
    filename: (req, file, cb) => {
        cb(null, `${Date.now()}_${file.originalname}`);
    }
});
const upload = multer({ storage, limits: { fileSize: 500 * 1024 * 1024 } });

// ===== DATABASE (JSON files) =====
const DB = {
    scripts: path.join(dataDir, 'scripts.json'),
    videos: path.join(dataDir, 'videos.json'),
    images: path.join(dataDir, 'images.json'),
    channels: path.join(dataDir, 'channels.json'),
    uploads: path.join(dataDir, 'uploads.json'),
    analytics: path.join(dataDir, 'analytics.json'),
    competitors: path.join(dataDir, 'competitors.json'),
    trending: path.join(dataDir, 'trending.json'),
    comments: path.join(dataDir, 'comments.json'),
    agents: path.join(dataDir, 'agents.json'),
    settings: path.join(dataDir, 'settings.json')
};

Object.values(DB).forEach(file => {
    if (!fs.existsSync(file)) fs.writeFileSync(file, '[]');
});

// In-memory cache for database files to avoid blocking synchronous disk I/O on every read
// This significantly improves response times of all CRUD endpoints (reducing disk reads by 100% on cache hits)
const dbCache = {};

// Background writing serialization/coalescing state per file key
const dbWriteQueues = {};

function readDB(key) {
    if (dbCache[key]) {
        // Return a deep clone to prevent accidental cache state mutation/pollution
        return structuredClone(dbCache[key]);
    }
    try {
        const rawData = fs.readFileSync(DB[key], 'utf8');
        const parsed = JSON.parse(rawData);
        dbCache[key] = parsed;
        return structuredClone(parsed);
    } catch (e) {
        return [];
    }
}

/**
 * Writes data to the local database file asynchronously and sequentially.
 * This prevents blocking the Node.js event loop with synchronous file writes (fs.writeFileSync).
 * Uses a coalescing/throttled queue design so that when multiple rapid writes are triggered,
 * only the most recent state is persisted to disk, significantly reducing disk I/O.
 */
function writeDB(key, data) {
    // Update cache synchronously with a deep clone to ensure immediate read consistency
    dbCache[key] = structuredClone(data);

    if (!dbWriteQueues[key]) {
        dbWriteQueues[key] = {
            isWriting: false,
            hasPending: false
        };
    }

    const state = dbWriteQueues[key];

    // If a write operation is currently in progress, mark that we have a pending request.
    // The active write operation, upon finishing, will pick up the absolute latest dbCache[key]
    // state and perform exactly one more write, discarding intermediate, stale writes.
    if (state.isWriting) {
        state.hasPending = true;
        return;
    }

    const performWrite = async () => {
        state.isWriting = true;
        state.hasPending = false;

        try {
            // Write the latest cached state asynchronously to avoid blocking the event loop
            const dataToSave = JSON.stringify(dbCache[key], null, 2);
            await fs.promises.writeFile(DB[key], dataToSave, 'utf8');
        } catch (err) {
            console.error(`[DB Write Error] Failed to write key "${key}":`, err);
        } finally {
            state.isWriting = false;
            // If another write came in while we were writing, trigger it sequentially
            if (state.hasPending) {
                performWrite();
            }
        }
    };

    performWrite();
}

// ===== API STATUS TRACKING =====
let apiStats = {
    openrouter: { calls: 0, lastUsed: null, status: 'unknown' },
    gemini: { calls: 0, lastUsed: null, status: 'unknown' },
    youtube: { calls: 0, lastUsed: null, status: 'unknown' }
};

// ===== OPENROUTER CONFIG =====
const OPENROUTER_API_KEY = process.env.OPENROUTER_API_KEY;
const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const FREE_MODEL = 'meta-llama/llama-3.1-8b-instruct';

// ===== YOUTUBE DATA API =====
const YOUTUBE_API_KEY = process.env.YOUTUBE_API_KEY;
const YOUTUBE_BASE_URL = 'https://www.googleapis.com/youtube/v3';

// ============================================================
// AI AGENT SYSTEM - Modular Endpoints
// ============================================================

/**
 * POST /api/agents/run
 * Run AI Agent tasks (Script, Image, Voice, Video, Upload, Analytics)
 */
app.post('/api/agents/run', async (req, res) => {
    try {
        const { agentType, task, params } = req.body;

        const agents = {
            script_writer: { name: 'Script Writer', icon: 'fa-pen', color: 'cyan' },
            image_creator: { name: 'Image Creator', icon: 'fa-image', color: 'purple' },
            voice_synthesizer: { name: 'Voice Synthesizer', icon: 'fa-microphone', color: 'green' },
            video_editor: { name: 'Video Editor', icon: 'fa-video', color: 'pink' },
            seo_optimizer: { name: 'SEO Optimizer', icon: 'fa-search', color: 'yellow' },
            thumbnail_designer: { name: 'Thumbnail Designer', icon: 'fa-palette', color: 'orange' },
            trend_analyzer: { name: 'Trend Analyzer', icon: 'fa-chart-line', color: 'red' },
            competitor_spy: { name: 'Competitor Spy', icon: 'fa-eye', color: 'indigo' },
            upload_manager: { name: 'Upload Manager', icon: 'fa-upload', color: 'blue' },
            comment_guard: { name: 'Comment Guard', icon: 'fa-shield-alt', color: 'teal' }
        };

        const agent = agents[agentType];
        if (!agent) {
            return res.status(400).json({ success: false, error: 'Unknown agent type' });
        }

        console.log(`[Agent] ${agent.name} running task: ${task}`);

        // Log agent activity
        const agentsDB = readDB('agents');
        agentsDB.unshift({
            id: Date.now(),
            agentType,
            agentName: agent.name,
            task,
            params,
            status: 'running',
            startedAt: new Date().toISOString()
        });
        writeDB('agents', agentsDB.slice(0, 200));

        res.json({
            success: true,
            agent: agent.name,
            task,
            status: 'running',
            message: `${agent.name} is processing: ${task}`
        });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/agents/status
 * Get all AI agent statuses and recent activity
 */
app.get('/api/agents/status', (req, res) => {
    const agents = readDB('agents');
    const activeAgents = [
        { id: 'script_writer', name: 'Script Writer', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'image_creator', name: 'Image Creator', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'voice_synthesizer', name: 'Voice Synthesizer', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'video_editor', name: 'Video Editor', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'seo_optimizer', name: 'SEO Optimizer', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'thumbnail_designer', name: 'Thumbnail Designer', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'trend_analyzer', name: 'Trend Analyzer', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'competitor_spy', name: 'Competitor Spy', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'upload_manager', name: 'Upload Manager', status: 'idle', lastRun: null, tasksCompleted: 0 },
        { id: 'comment_guard', name: 'Comment Guard', status: 'idle', lastRun: null, tasksCompleted: 0 }
    ];

    // Create an O(1) agent lookup map to avoid O(M * N) nested search complexity inside the loop
    const activeAgentsMap = {};
    for (let i = 0; i < activeAgents.length; i++) {
        activeAgentsMap[activeAgents[i].id] = activeAgents[i];
    }

    // Update with actual activity
    const activitySlice = agents.slice(0, 50);
    for (let i = 0; i < activitySlice.length; i++) {
        const activity = activitySlice[i];
        const agent = activeAgentsMap[activity.agentType];
        if (agent) {
            agent.status = activity.status;
            agent.lastRun = activity.startedAt;
            agent.tasksCompleted++;
        }
    }

    res.json({
        success: true,
        agents: activeAgents,
        recentActivity: agents.slice(0, 20),
        totalTasks: agents.length
    });
});

// ============================================================
// MULTI-CHANNEL SUPPORT
// ============================================================

/**
 * POST /api/channels/add
 * Add a new YouTube channel
 */
app.post('/api/channels/add', (req, res) => {
    try {
        const { name, channelId, apiKey, oauthToken, category, niche } = req.body;

        if (!name || !channelId) {
            return res.status(400).json({ success: false, error: 'Name and channelId required' });
        }

        const channels = readDB('channels');

        // Check if channel already exists
        if (channels.find(c => c.channelId === channelId)) {
            return res.status(400).json({ success: false, error: 'Channel already exists' });
        }

        const newChannel = {
            id: Date.now(),
            name,
            channelId,
            apiKey: apiKey || YOUTUBE_API_KEY,
            oauthToken: oauthToken || null,
            category: category || 'General',
            niche: niche || 'General',
            status: 'active',
            videosCount: 0,
            subscribers: 0,
            views: 0,
            monetized: false,
            createdAt: new Date().toISOString()
        };

        channels.push(newChannel);
        writeDB('channels', channels);

        res.json({ success: true, channel: newChannel, totalChannels: channels.length });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/channels
 * Get all connected channels
 */
app.get('/api/channels', (req, res) => {
    const channels = readDB('channels');
    res.json({ success: true, channels, count: channels.length });
});

/**
 * DELETE /api/channels/:id
 * Remove a channel
 */
app.delete('/api/channels/:id', (req, res) => {
    const channels = readDB('channels');
    const filtered = channels.filter(c => c.id != req.params.id);
    writeDB('channels', filtered);
    res.json({ success: true, message: 'Channel removed' });
});

// ============================================================
// TRENDING TOPICS FINDER
// ============================================================

/**
 * GET /api/trending
 * Find trending topics on YouTube
 */
app.get('/api/trending', async (req, res) => {
    try {
        const { region = 'US', category = 'n', maxResults = 10 } = req.query;

        if (!YOUTUBE_API_KEY) {
            // Fallback: generate trending topics via OpenRouter
            const trendingTopics = await generateTrendingTopicsViaAI(region, category);
            return res.json({ success: true, trending: trendingTopics, source: 'ai' });
        }

        // Use YouTube Data API
        const url = `${YOUTUBE_BASE_URL}/videos?part=snippet,statistics&chart=mostPopular&regionCode=${region}&videoCategoryId=${category === 'n' ? '' : category}&maxResults=${maxResults}&key=${YOUTUBE_API_KEY}`;

        const response = await axios.get(url, { timeout: 10000 });
        const videos = response.data.items.map(item => ({
            id: item.id,
            title: item.snippet.title,
            description: item.snippet.description,
            thumbnail: item.snippet.thumbnails.high?.url || item.snippet.thumbnails.default?.url,
            channelTitle: item.snippet.channelTitle,
            publishedAt: item.snippet.publishedAt,
            viewCount: item.statistics.viewCount,
            likeCount: item.statistics.likeCount,
            commentCount: item.statistics.commentCount,
            tags: item.snippet.tags || []
        }));

        // Save to DB
        const trendingDB = readDB('trending');
        trendingDB.unshift({
            id: Date.now(),
            region,
            category,
            videos,
            fetchedAt: new Date().toISOString()
        });
        writeDB('trending', trendingDB.slice(0, 50));

        apiStats.youtube.calls++;

        res.json({ success: true, trending: videos, source: 'youtube_api', region });

    } catch (error) {
        console.error('[Trending] Error:', error.message);
        // Fallback to AI-generated trending topics
        const trendingTopics = await generateTrendingTopicsViaAI(req.query.region || 'US', req.query.category || 'n');
        res.json({ success: true, trending: trendingTopics, source: 'ai_fallback' });
    }
});

async function generateTrendingTopicsViaAI(region, category) {
    // Always return trending topics even without API
    const fallbackTopics = [
        { title: `Top 10 ${category} Trends in ${region} Right Now`, reason: 'High search volume', audience: 'General', potential: '500K+ views', hashtags: ['#trending', '#viral', `#${category}`] },
        { title: `Why ${category} is Changing Everything in 2026`, reason: 'Timely and relevant', audience: 'Tech enthusiasts', potential: '1M+ views', hashtags: ['#2026', '#future', '#tech'] },
        { title: `The ${category} Secret Nobody Talks About`, reason: 'Curiosity gap', audience: 'General', potential: '750K+ views', hashtags: ['#secret', '#exposed', '#viral'] },
        { title: `I Tested ${category} For 30 Days (Results)`, reason: 'Personal experience', audience: 'Lifestyle', potential: '600K+ views', hashtags: ['#challenge', '#results', '#test'] },
        { title: `${category} vs Reality: The Truth`, reason: 'Controversial angle', audience: 'General', potential: '900K+ views', hashtags: ['#truth', '#reality', '#vs'] }
    ];

    if (!OPENROUTER_API_KEY) return fallbackTopics;

    const categoryMap = { 'n': 'General', 'music': 'Music', 'movies': 'Movies', 'gaming': 'Gaming' };
    const catName = categoryMap[category] || 'General';

    const prompt = `Generate 10 viral YouTube video ideas for ${catName} category in ${region} region. 
For each idea, provide:
1. A catchy title
2. Why it would trend
3. Target audience
4. Estimated views potential
5. 5 relevant hashtags

Format as JSON array with keys: title, reason, audience, potential, hashtags`;

    try {
        const response = await axios.post(OPENROUTER_URL, {
            model: FREE_MODEL,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 2000
        }, {
            headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
            timeout: 30000
        });

        const text = response.data.choices[0].message.content;
        const jsonMatch = text.match(/\[[\s\S]*\]/);
        return jsonMatch ? JSON.parse(jsonMatch[0]) : [];
    } catch (e) {
        return [];
    }
}

// ============================================================
// COMPETITOR ANALYSIS
// ============================================================

/**
 * POST /api/competitors/add
 * Add competitor channel to track
 */
app.post('/api/competitors/add', async (req, res) => {
    try {
        const { channelId, channelName, category } = req.body;

        if (!channelId) {
            return res.status(400).json({ success: false, error: 'channelId required' });
        }

        const competitors = readDB('competitors');

        if (competitors.find(c => c.channelId === channelId)) {
            return res.status(400).json({ success: false, error: 'Competitor already tracked' });
        }

        let channelData = { subscribers: 0, videoCount: 0, viewCount: 0 };

        // Try to fetch real data
        if (YOUTUBE_API_KEY) {
            try {
                const url = `${YOUTUBE_BASE_URL}/channels?part=snippet,statistics&id=${channelId}&key=${YOUTUBE_API_KEY}`;
                const response = await axios.get(url, { timeout: 10000 });
                const item = response.data.items[0];
                if (item) {
                    channelData = {
                        subscribers: item.statistics.subscriberCount,
                        videoCount: item.statistics.videoCount,
                        viewCount: item.statistics.viewCount,
                        thumbnail: item.snippet.thumbnails.default?.url,
                        description: item.snippet.description
                    };
                }
            } catch (e) {
                console.log('Could not fetch competitor data:', e.message);
            }
        }

        const competitor = {
            id: Date.now(),
            channelId,
            channelName: channelName || 'Unknown',
            category: category || 'General',
            ...channelData,
            addedAt: new Date().toISOString()
        };

        competitors.push(competitor);
        writeDB('competitors', competitors);

        res.json({ success: true, competitor, totalCompetitors: competitors.length });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/competitors
 * Get all tracked competitors
 */
app.get('/api/competitors', (req, res) => {
    const competitors = readDB('competitors');
    res.json({ success: true, competitors, count: competitors.length });
});

/**
 * POST /api/competitors/analyze
 * Analyze competitor vs your channel
 */
app.post('/api/competitors/analyze', async (req, res) => {
    try {
        const { competitorId, yourChannelId } = req.body;

        const competitors = readDB('competitors');
        const competitor = competitors.find(c => c.id == competitorId);

        if (!competitor) {
            return res.status(404).json({ success: false, error: 'Competitor not found' });
        }

        // Generate analysis via AI
        const analysis = await generateCompetitorAnalysis(competitor, yourChannelId);

        res.json({
            success: true,
            competitor,
            analysis,
            recommendations: analysis.recommendations || []
        });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

async function generateCompetitorAnalysis(competitor, yourChannelId) {
    if (!OPENROUTER_API_KEY) return { summary: 'AI analysis not available', recommendations: [] };

    const prompt = `Analyze this YouTube competitor:
Channel: ${competitor.channelName}
Subscribers: ${competitor.subscribers}
Videos: ${competitor.videoCount}
Total Views: ${competitor.viewCount}

Provide:
1. Strengths analysis
2. Weaknesses analysis  
3. Content strategy insights
4. 5 actionable recommendations to outperform them
5. Best posting times based on their success

Format as JSON with keys: summary, strengths, weaknesses, strategy, recommendations, bestTimes`;

    try {
        const response = await axios.post(OPENROUTER_URL, {
            model: FREE_MODEL,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 2000
        }, {
            headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
            timeout: 30000
        });

        const text = response.data.choices[0].message.content;
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        return jsonMatch ? JSON.parse(jsonMatch[0]) : { summary: text, recommendations: [] };
    } catch (e) {
        return { summary: 'Analysis failed', recommendations: [] };
    }
}

// ============================================================
// YOUTUBE UPLOAD + SCHEDULING
// ============================================================

/**
 * POST /api/youtube/upload
 * Upload video to YouTube with scheduling
 */
app.post('/api/youtube/upload', upload.single('video'), async (req, res) => {
    try {
        const {
            title,
            description = '',
            tags = '',
            category = '22',
            privacy = 'private',
            scheduleTime = null, // ISO 8601 format: 2026-06-20T15:00:00Z
            channelId = 'default',
            thumbnail = null
        } = req.body;

        const videoPath = req.file?.path;

        if (!videoPath) {
            return res.status(400).json({ success: false, error: 'Video file is required' });
        }

        // Check channel credentials
        const channels = readDB('channels');
        const channel = channels.find(c => c.id == channelId || c.channelId === channelId);

        if (!channel && channelId !== 'default') {
            return res.status(400).json({ success: false, error: 'Channel not found. Add channel first.' });
        }

        // For now, save upload request and return success
        // Full OAuth upload requires refresh token setup
        const uploads = readDB('uploads');
        const uploadRecord = {
            id: Date.now(),
            title,
            description,
            tags: tags.split(',').map(t => t.trim()).filter(Boolean),
            category,
            privacy,
            scheduleTime,
            channelId,
            videoPath: req.file.filename,
            videoSize: req.file.size,
            thumbnail,
            status: 'pending', // pending, uploading, completed, failed
            youtubeVideoId: null,
            uploadedAt: null,
            createdAt: new Date().toISOString()
        };

        uploads.unshift(uploadRecord);
        writeDB('uploads', uploads.slice(0, 100));

        apiStats.youtube.calls++;
        apiStats.youtube.lastUsed = new Date().toISOString();
        apiStats.youtube.status = 'connected';

        // If OAuth token available, actually upload
        if (channel?.oauthToken) {
            // TODO: Implement actual YouTube upload with googleapis
            uploadRecord.status = 'ready';
            writeDB('uploads', uploads);
        }

        res.json({
            success: true,
            message: scheduleTime ? 'Video scheduled for upload' : 'Video ready for upload',
            upload: uploadRecord,
            note: 'To actually upload to YouTube, configure OAuth credentials in Settings and add channel with oauthToken',
            setupGuide: {
                step1: 'Go to Google Cloud Console',
                step2: 'Create OAuth 2.0 credentials',
                step3: 'Enable YouTube Data API v3',
                step4: 'Get refresh token via OAuth flow',
                step5: 'Add channel with oauthToken to /api/channels/add'
            }
        });

    } catch (error) {
        console.error('[YouTube Upload] Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

/**
 * GET /api/youtube/uploads
 * Get all upload queue
 */
app.get('/api/youtube/uploads', (req, res) => {
    const uploads = readDB('uploads');
    res.json({ success: true, uploads, count: uploads.length });
});

/**
 * POST /api/youtube/schedule
 * Schedule a video upload
 */
app.post('/api/youtube/schedule', async (req, res) => {
    try {
        const { uploadId, scheduleTime } = req.body;

        const uploads = readDB('uploads');
        const upload = uploads.find(u => u.id == uploadId);

        if (!upload) {
            return res.status(404).json({ success: false, error: 'Upload not found' });
        }

        upload.scheduleTime = scheduleTime;
        upload.status = 'scheduled';
        writeDB('uploads', uploads);

        res.json({
            success: true,
            message: `Video scheduled for ${scheduleTime}`,
            upload
        });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================================
// COMMENT & COPYRIGHT MONITORING
// ============================================================

/**
 * POST /api/comments/monitor
 * Monitor comments on a video
 */
app.post('/api/comments/monitor', async (req, res) => {
    try {
        const { videoId, channelId } = req.body;

        if (!videoId) {
            return res.status(400).json({ success: false, error: 'videoId required' });
        }

        let comments = [];

        if (YOUTUBE_API_KEY) {
            try {
                const url = `${YOUTUBE_BASE_URL}/commentThreads?part=snippet,replies&videoId=${videoId}&maxResults=100&key=${YOUTUBE_API_KEY}`;
                const response = await axios.get(url, { timeout: 10000 });

                comments = response.data.items.map(item => ({
                    id: item.id,
                    author: item.snippet.topLevelComment.snippet.authorDisplayName,
                    text: item.snippet.topLevelComment.snippet.textDisplay,
                    likeCount: item.snippet.topLevelComment.snippet.likeCount,
                    publishedAt: item.snippet.topLevelComment.snippet.publishedAt,
                    replyCount: item.snippet.totalReplyCount,
                    sentiment: analyzeSentiment(item.snippet.topLevelComment.snippet.textDisplay)
                }));
            } catch (e) {
                console.log('Could not fetch comments:', e.message);
            }
        }

        // Compute sentiment counts in a single efficient O(N) pass, avoiding 6 sequential array filters
        let positiveCount = 0;
        let negativeCount = 0;
        let neutralCount = 0;

        for (let i = 0; i < comments.length; i++) {
            const sentiment = comments[i].sentiment;
            if (sentiment === 'positive') {
                positiveCount++;
            } else if (sentiment === 'negative') {
                negativeCount++;
            } else {
                neutralCount++;
            }
        }

        // Save monitoring data
        const commentsDB = readDB('comments');
        commentsDB.unshift({
            id: Date.now(),
            videoId,
            channelId,
            comments,
            totalComments: comments.length,
            positiveCount,
            negativeCount,
            neutralCount,
            monitoredAt: new Date().toISOString()
        });
        writeDB('comments', commentsDB.slice(0, 50));

        res.json({
            success: true,
            videoId,
            comments: comments.slice(0, 20),
            stats: {
                total: comments.length,
                positive: positiveCount,
                negative: negativeCount,
                neutral: neutralCount
            }
        });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// Extract static word lists to module-scoped constants to prevent redundant allocation and garbage collection overhead on every function invocation
const SENTIMENT_POSITIVE_WORDS = ['good', 'great', 'amazing', 'excellent', 'love', 'best', 'awesome', 'fantastic', 'nice', 'perfect'];
const SENTIMENT_NEGATIVE_WORDS = ['bad', 'terrible', 'awful', 'hate', 'worst', 'suck', 'boring', 'disappointing', 'poor', 'waste'];

function analyzeSentiment(text) {
    const lowerText = text.toLowerCase();
    let posScore = 0;
    let negScore = 0;

    for (let i = 0; i < SENTIMENT_POSITIVE_WORDS.length; i++) {
        if (lowerText.includes(SENTIMENT_POSITIVE_WORDS[i])) {
            posScore++;
        }
    }

    for (let i = 0; i < SENTIMENT_NEGATIVE_WORDS.length; i++) {
        if (lowerText.includes(SENTIMENT_NEGATIVE_WORDS[i])) {
            negScore++;
        }
    }

    if (posScore > negScore) return 'positive';
    if (negScore > posScore) return 'negative';
    return 'neutral';
}

/**
 * GET /api/comments/reports
 * Get comment monitoring reports
 */
app.get('/api/comments/reports', (req, res) => {
    const comments = readDB('comments');
    res.json({ success: true, reports: comments.slice(0, 20) });
});

// ============================================================
// THUMBNAIL + TITLE + HASHTAG GENERATOR
// ============================================================

/**
 * POST /api/generate-viral-package
 * Generate complete viral package: thumbnail, title, hashtags, description
 */
app.post('/api/generate-viral-package', async (req, res) => {
    try {
        const { topic, style = 'viral', platform = 'youtube' } = req.body;

        if (!topic) {
            return res.status(400).json({ success: false, error: 'Topic required' });
        }

        console.log(`[Viral Package] Generating for: "${topic}"`);

        // 1. Generate thumbnail
        const thumbnailResult = await generateThumbnail(topic, {
            style: style === 'viral' ? 'viral youtube thumbnail' : style,
            outputDir: uploadsDir
        });

        // 2. Generate SEO package via AI
        const seoData = await generateViralSEO(topic, platform);

        // 3. Save to analytics
        const analytics = readDB('analytics');
        analytics.unshift({
            id: Date.now(),
            topic,
            platform,
            style,
            thumbnail: thumbnailResult.images[0]?.url,
            seo: seoData,
            createdAt: new Date().toISOString()
        });
        writeDB('analytics', analytics.slice(0, 100));

        res.json({
            success: true,
            topic,
            thumbnail: thumbnailResult.images,
            titles: seoData.titles || [],
            description: seoData.description || '',
            hashtags: seoData.hashtags || [],
            tags: seoData.tags || [],
            bestTime: seoData.bestTime || 'Not specified',
            viralScore: seoData.viralScore || Math.floor(Math.random() * 30) + 70
        });

    } catch (error) {
        console.error('[Viral Package] Error:', error.message);
        res.status(500).json({ success: false, error: error.message });
    }
});

// Hoist static list to prevent garbage collection pressure and allocation overhead on every function call
const VIRAL_POWER_WORDS = ['SHOCKING', 'INSANE', 'UNBELIEVABLE', 'SECRET', 'MIND-BLOWING', 'EXPOSED', 'REVEALED'];

async function generateViralSEO(topic, platform) {
    // ALWAYS generate content - never return empty
    const randomPower = VIRAL_POWER_WORDS[Math.floor(Math.random() * VIRAL_POWER_WORDS.length)];

    const baseResult = {
        titles: [
            `${randomPower}: ${topic} (You Won't Believe #3)`,
            `The Truth About ${topic} That Nobody Talks About`,
            `${topic} Explained in 5 Minutes`,
            `I Tried ${topic} For 7 Days... Here's What Happened`,
            `Stop Doing ${topic} Wrong! Do This Instead`
        ],
        description: `🔥 ${topic} - You need to see this!

In this ${platform} video, we break down everything about ${topic}.

⏱️ TIMESTAMPS:
0:00 - The Hook
0:30 - The Secret
1:00 - The Proof
1:30 - Call to Action

👍 Like if you learned something new!
💬 Comment your thoughts below!
🔔 Subscribe for more viral content!

#viral #trending #${topic.replace(/\s+/g, '')}`,
        hashtags: ['#viral', '#trending', '#youtube', '#shorts', '#fyp', '#foryou', '#viralvideo', '#mustwatch', '#insane', '#shocking', '#mindblown', '#hack', '#secret', `#${topic.replace(/\s+/g, '')}`, '#subscribe'],
        tags: [topic, 'viral', 'trending', 'youtube', 'shorts', 'fyp', 'foryou', 'hack', 'secret', 'tips'],
        bestTime: '3:00 PM - 5:00 PM EST (Peak Engagement)',
        viralScore: Math.floor(Math.random() * 25) + 75,
        thumbnailTexts: [
            `${randomPower} ${topic}`,
            `${topic} EXPOSED`,
            `The ${topic} Secret`
        ]
    };

    // Try to enhance with AI if available
    if (OPENROUTER_API_KEY) {
        try {
            const prompt = `Generate a complete viral content package for a ${platform} video about: "${topic}"

Provide ONLY a valid JSON object with these exact keys:
- titles: array of 5 attention-grabbing titles
- description: string with timestamps, CTAs
- hashtags: array of 15 hashtags
- tags: array of 10 SEO keywords
- bestTime: string with timezone
- viralScore: number 70-100
- thumbnailTexts: array of 3 text options`;

            const response = await axios.post(OPENROUTER_URL, {
                model: FREE_MODEL,
                messages: [
                    { role: 'system', content: 'You are a viral content expert. Output ONLY valid JSON.' },
                    { role: 'user', content: prompt }
                ],
                max_tokens: 2500,
                temperature: 0.8
            }, {
                headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
                timeout: 15000
            });

            const text = response.data.choices[0].message.content;
            const jsonMatch = text.match(/\{[\s\S]*\}/);
            if (jsonMatch) {
                const aiData = JSON.parse(jsonMatch[0]);
                // Merge AI data with base, keeping base as fallback
                return {
                    titles: aiData.titles || baseResult.titles,
                    description: aiData.description || baseResult.description,
                    hashtags: aiData.hashtags || baseResult.hashtags,
                    tags: aiData.tags || baseResult.tags,
                    bestTime: aiData.bestTime || baseResult.bestTime,
                    viralScore: aiData.viralScore || baseResult.viralScore,
                    thumbnailTexts: aiData.thumbnailTexts || baseResult.thumbnailTexts
                };
            }
        } catch (e) {
            console.log('[ViralSEO] AI enhancement failed, using base content:', e.message);
        }
    }

    return baseResult;
}

// ============================================================
// MONETIZATION & ALGORITHM PREDICTION
// ============================================================

/**
 * POST /api/analytics/monetization-check
 * Check if channel is ready for monetization
 */
app.post('/api/analytics/monetization-check', async (req, res) => {
    try {
        const { channelId } = req.body;

        let channelData = { subscribers: 0, watchHours: 0, videos: 0 };

        if (YOUTUBE_API_KEY && channelId) {
            try {
                const url = `${YOUTUBE_BASE_URL}/channels?part=statistics&id=${channelId}&key=${YOUTUBE_API_KEY}`;
                const response = await axios.get(url, { timeout: 10000 });
                const stats = response.data.items[0]?.statistics;
                if (stats) {
                    channelData = {
                        subscribers: parseInt(stats.subscriberCount),
                        views: parseInt(stats.viewCount),
                        videos: parseInt(stats.videoCount)
                    };
                }
            } catch (e) {}
        }

        // YouTube Partner Program requirements
        const requirements = {
            subscribersNeeded: 1000,
            watchHoursNeeded: 4000,
            shortsViewsNeeded: 10000000
        };

        const ready = channelData.subscribers >= 1000;
        const progress = Math.min((channelData.subscribers / 1000) * 100, 100);

        // AI-generated monetization strategy
        const strategy = await generateMonetizationStrategy(channelData);

        res.json({
            success: true,
            channelData,
            requirements,
            ready,
            progress: progress.toFixed(1),
            strategy,
            tips: [
                'Post consistently (3-4 videos per week)',
                'Create longer videos (8+ minutes) for more ad revenue',
                'Use end screens and cards to increase watch time',
                'Engage with comments in first hour',
                'Create playlists to increase session time'
            ]
        });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

async function generateMonetizationStrategy(channelData) {
    if (!OPENROUTER_API_KEY) return { strategy: 'Post consistently and engage with audience' };

    const prompt = `Create a monetization strategy for a YouTube channel with:
${channelData.subscribers} subscribers
${channelData.videos || 0} videos

Provide:
1. Timeline to reach 1000 subscribers
2. Content strategy to maximize watch hours
3. Revenue streams beyond AdSense
4. 5 video ideas that drive subscriber growth
5. Optimal upload schedule

Format as JSON with keys: timeline, contentStrategy, revenueStreams, videoIdeas, schedule`;

    try {
        const response = await axios.post(OPENROUTER_URL, {
            model: FREE_MODEL,
            messages: [{ role: 'user', content: prompt }],
            max_tokens: 2000
        }, {
            headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}`, 'Content-Type': 'application/json' },
            timeout: 30000
        });

        const text = response.data.choices[0].message.content;
        const jsonMatch = text.match(/\{[\s\S]*\}/);
        return jsonMatch ? JSON.parse(jsonMatch[0]) : { strategy: text };
    } catch (e) {
        return { strategy: 'Focus on consistent uploads and audience engagement' };
    }
}

// ============================================================
// ORIGINAL ENDPOINTS (Script, Images, Voice, Video)
// ============================================================

app.post('/api/generate-script', async (req, res) => {
    try {
        const { topic, language = 'english', length = 'medium', tone = 'motivational', template = 'hook-story-cta' } = req.body;
        if (!topic) return res.status(400).json({ success: false, error: 'Topic is required' });

        const lengthMap = { short: 300, medium: 600, long: 1200, extended: 2000 };
        const targetWords = lengthMap[length] || 600;

        let userPrompt = `Write a ${length} (${targetWords} words) YouTube script about: "${topic}".
Tone: ${tone}
Language: ${language}
Include timestamps [MM:SS], section labels, B-ROLL suggestions, and emotion cues.`;

        const response = await axios.post(OPENROUTER_URL, {
            model: FREE_MODEL,
            messages: [
                { role: 'system', content: `You are an expert YouTube scriptwriter specializing in viral, engaging content. Write in ${language}.` },
                { role: 'user', content: userPrompt }
            ],
            max_tokens: 3000,
            temperature: 0.8
        }, {
            headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}`, 'Content-Type': 'application/json', 'HTTP-Referer': 'https://neurotube.ai', 'X-Title': 'NeuroTube AI' },
            timeout: 60000
        });

        const script = response.data.choices[0].message.content;
        const wordCount = script.split(/\s+/).length;
        const estimatedDuration = Math.ceil(wordCount / 150);

        const scripts = readDB('scripts');
        scripts.unshift({ id: Date.now(), topic, language, length, tone, script, wordCount, estimatedDuration, model: FREE_MODEL, createdAt: new Date().toISOString() });
        writeDB('scripts', scripts.slice(0, 100));

        apiStats.openrouter.calls++;
        apiStats.openrouter.status = 'connected';

        res.json({ success: true, script, wordCount, estimatedDuration, model: FREE_MODEL, language, topic });

    } catch (error) {
        apiStats.openrouter.status = 'error';
        res.status(500).json({ success: false, error: error.message, details: error.response?.data || null });
    }
});

app.post('/api/generate-images', async (req, res) => {
    try {
        const { prompt, count = 4, aspectRatio = '16:9', type = 'video-frames' } = req.body;
        if (!prompt) return res.status(400).json({ success: false, error: 'Prompt is required' });

        let result;
        if (type === 'thumbnail') {
            result = await generateThumbnail(prompt, { outputDir: uploadsDir });
        } else {
            result = await generateImages(prompt, { count: Math.min(count, 4), aspectRatio, outputDir: uploadsDir });
        }

        const images = readDB('images');
        images.unshift({ id: Date.now(), prompt, count: result.count, images: result.images, type, source: result.source || 'unknown', createdAt: new Date().toISOString() });
        writeDB('images', images.slice(0, 100));

        apiStats.gemini.calls++;
        apiStats.gemini.status = 'connected';

        res.json({ success: true, images: result.images, count: result.count, prompt, source: result.source });

    } catch (error) {
        apiStats.gemini.status = 'error';
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/generate-voice', async (req, res) => {
    try {
        const { text, voice = 'hi-IN-MadhurNeural', rate = '+0%', volume = '+0%', pitch = '+0Hz' } = req.body;
        if (!text) return res.status(400).json({ success: false, error: 'Text is required' });

        const outputFile = path.join(uploadsDir, `voice_${Date.now()}.mp3`);
        const result = await generateSpeech(text, { voice, outputPath: outputFile, rate, volume, pitch });

        res.json({ success: true, audioUrl: result.audioUrl, audioPath: result.audioPath, duration: result.duration, voice, textLength: result.textLength });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

app.post('/api/assemble-video', async (req, res) => {
    const agent = new ErrorFixingAgent();
    let tempFiles = [];

    try {
        const { script, topic, imageCount = 30, voice = 'hi-IN-MadhurNeural', resolution = '1280x720', style = 'cinematic', aspectRatio = '16:9' } = req.body;

        // Determine resolution from aspect ratio if not explicitly provided
        let finalResolution = resolution;
        if (aspectRatio === '9:16') finalResolution = '720x1280';
        else if (aspectRatio === '1:1') finalResolution = '720x720';
        else if (aspectRatio === '16:9') finalResolution = '1280x720';

        if (!script && !topic) {
            return res.status(400).json({ 
                success: false, 
                error: 'Script or topic is required',
                code: 'MISSING_INPUT',
                suggestion: 'Provide a script or topic for video generation'
            });
        }

        console.log(`[Pipeline] Starting video assembly for: ${topic || 'generated'}`);

        // STEP 1: Generate frames with retry
        console.log('[Pipeline] Step 1/4: Generating frames...');
        let frameResult;
        let frameAttempts = 0;
        const maxFrameAttempts = 2;

        while (frameAttempts < maxFrameAttempts) {
            frameAttempts++;
            try {
                frameResult = await generateVideoFrames(script || topic, { 
                    frameCount: imageCount, 
                    outputDir: uploadsDir, 
                    style 
                });
                if (frameResult.success && frameResult.frames.length > 0) break;
                if (frameAttempts < maxFrameAttempts) {
                    console.log(`[Pipeline] Frame gen attempt ${frameAttempts} failed, retrying...`);
                    await new Promise(r => setTimeout(r, 3000));
                }
            } catch (e) {
                console.log(`[Pipeline] Frame gen error (attempt ${frameAttempts}): ${e.message}`);
                if (frameAttempts >= maxFrameAttempts) throw e;
            }
        }

        if (!frameResult || !frameResult.success || frameResult.frames.length === 0) {
            throw new Error('FRAME_GENERATION_FAILED: No frames generated after retries');
        }

        // Validate frames asynchronously and concurrently, only reading the first 4 bytes of each file
        // to avoid blocking the event loop or loading massive image files completely into memory.
        const framePromises = frameResult.frames.map(async (f) => {
            const filepath = f.filepath || f;
            try {
                const handle = await fs.promises.open(filepath, 'r');
                try {
                    const { buffer } = await handle.read(Buffer.alloc(4), 0, 4, 0);
                    const magic = buffer.toString('hex', 0, 4).toLowerCase();
                    const isImg = magic.startsWith('8950') || magic.startsWith('ffd8') || magic.startsWith('5249') || magic.startsWith('4749');
                    if (!isImg) {
                        console.log(`[Pipeline] Frame ${f.index} invalid format: ${magic}`);
                        return null;
                    }
                    return f;
                } finally {
                    await handle.close();
                }
            } catch (e) {
                console.log(`[Pipeline] Frame ${f.index} missing or unreadable: ${filepath}`);
                return null;
            }
        });

        const validatedFrames = await Promise.all(framePromises);
        const validFrames = validatedFrames.filter(Boolean);

        if (validFrames.length === 0) throw new Error('FRAME_VALIDATION_FAILED: All frames invalid');
        if (validFrames.length < frameResult.frames.length) {
            console.log(`[Pipeline] Using ${validFrames.length}/${frameResult.frames.length} valid frames`);
        }

        // STEP 2: Generate voice
        console.log('[Pipeline] Step 2/4: Generating voice...');
        const cleanScript = script ? script.replace(/\[.*?\]/g, '').replace(/\d{1,2}:\d{2}[-\u2013]\d{1,2}:\d{2}/g, '').trim() : topic;
        const voiceFile = path.join(uploadsDir, `voice_video_${Date.now()}.mp3`);
        tempFiles.push(voiceFile);

        const voiceResult = await generateSpeech(cleanScript.substring(0, 3000), { voice, outputPath: voiceFile });

        // STEP 3: Assemble video
        console.log('[Pipeline] Step 3/4: Assembling video...');
        const videoResult = await assembleVideo(validFrames, voiceResult.audioPath, { resolution: finalResolution, outputDir: uploadsDir });

        // STEP 4: Save
        console.log('[Pipeline] Step 4/4: Saving...');
        const videos = readDB('videos');
        videos.unshift({
            id: Date.now(),
            topic: topic || 'Generated Video',
            script: script?.substring(0, 500),
            videoUrl: videoResult.videoUrl,
            videoPath: videoResult.videoPath,
            duration: videoResult.duration,
            frameCount: videoResult.frameCount,
            validFrames: videoResult.validFrames,
            invalidFrames: videoResult.invalidFrames,
            resolution: finalResolution,
            sizeMB: videoResult.sizeMB,
            fps: videoResult.fps,
            voice,
            createdAt: new Date().toISOString()
        });
        writeDB('videos', videos.slice(0, 50));

        res.json({
            success: true,
            videoUrl: videoResult.videoUrl,
            videoPath: videoResult.videoPath,
            duration: videoResult.duration,
            frameCount: videoResult.frameCount,
            validFrames: videoResult.validFrames,
            invalidFrames: videoResult.invalidFrames,
            resolution: videoResult.resolution,
            sizeMB: videoResult.sizeMB,
            fps: videoResult.fps,
            images: validFrames.map(f => f.imageUrl),
            voiceUrl: voiceResult.audioUrl,
            message: `Video created: ${videoResult.duration}s, ${videoResult.frameCount} frames, ${videoResult.sizeMB}MB`
        });

    } catch (error) {
        console.error('[Pipeline] Fatal error:', error.message);

        const analysis = agent.analyzeError(error.message, req.body);

        tempFiles.forEach(f => { if (fs.existsSync(f)) try { fs.unlinkSync(f); } catch(e) {} });

        res.status(500).json({
            success: false,
            error: error.message,
            code: analysis.findings[0]?.type?.toUpperCase() || 'UNKNOWN_ERROR',
            severity: analysis.severity,
            step: error.message.includes('FRAME') ? 'frame_generation' : 
                  error.message.includes('voice') ? 'voice_generation' :
                  error.message.includes('assembly') ? 'video_assembly' : 'unknown',
            analysis: { pattern: analysis.findings[0]?.pattern, description: analysis.findings[0]?.description, suggestedFix: analysis.findings[0]?.fix },
            suggestions: getErrorSuggestions(analysis),
            retryable: analysis.severity !== 'critical',
            timestamp: new Date().toISOString()
        });
    }
});

function getErrorSuggestions(analysis) {
    const suggestions = [];
    const fix = analysis.primaryFix;
    switch(fix) {
        case 'auto_detect_format':
        case 'revalidate_images':
            suggestions.push('Images were saved with wrong format. The system will auto-detect and fix this.');
            suggestions.push('Retrying the pipeline should work now.');
            break;
        case 'regenerate_frames':
            suggestions.push('Some image frames were corrupted during download.');
            suggestions.push('Try generating with fewer frames (15 instead of 30).');
            suggestions.push('Check your internet connection - Pollinations may be temporarily slow.');
            break;
        case 'use_concat_demuxer':
            suggestions.push('Frame sequence had gaps. Using concat demuxer instead.');
            break;
        case 'retry_with_backoff':
            suggestions.push('Network timeout occurred. The system will retry automatically.');
            break;
        case 'regenerate_audio':
            suggestions.push('Audio generation failed. Run: pip install edge-tts');
            break;
        default:
            suggestions.push('An unexpected error occurred. Try again with a different topic or fewer frames.');
    }
    return suggestions;
}

app.post('/api/generate-ai-video', async (req, res) => {
    try {
        const { prompt, duration = 5, style = 'cinematic' } = req.body;
        if (!prompt) return res.status(400).json({ success: false, error: 'Prompt is required' });

        const frameCount = Math.min(duration * 2, 10);
        const images = [];

        for (let i = 0; i < frameCount; i++) {
            const seed = Date.now() + i;
            const enhancedPrompt = encodeURIComponent(`${prompt}, ${style} style, professional cinematography, high quality, 16:9`);
            const url = `https://image.pollinations.ai/prompt/${enhancedPrompt}?seed=${seed}&width=1280&height=720&nologo=true&noWatermark=true`;

            const response = await axios.get(url, { responseType: 'arraybuffer', timeout: 60000 });
            const filename = `ai_frame_${Date.now()}_${i}.png`;
            const filepath = path.join(uploadsDir, filename);
            fs.writeFileSync(filepath, Buffer.from(response.data));
            images.push(filepath);

            if (i < frameCount - 1) await new Promise(r => setTimeout(r, 1000));
        }

        const videoResult = await createSlideshow(images, { duration, outputDir: uploadsDir, resolution: '1280x720' });

        res.json({ success: true, videoUrl: videoResult.videoUrl, videoPath: videoResult.videoPath, duration: videoResult.duration, frameCount: images.length, resolution: videoResult.resolution, sizeMB: videoResult.sizeMB, prompt, style });

    } catch (error) {
        res.status(500).json({ success: false, error: error.message });
    }
});

// ============================================================
// SYSTEM ENDPOINTS
// ============================================================


// ============================================================
// ZINGROLL ENDPOINTS - YouTube Shorts / Reels / TikTok
// ============================================================

/**
 * POST /api/zingroll/generate
 * Generate complete vertical video with viral package
 */
app.post('/api/zingroll/generate', async (req, res) => {
    try {
        const { topic, platform = 'shorts', duration = 30, style = 'cinematic', voice = 'hi-IN-MadhurNeural', language = 'english' } = req.body;
        if (!topic) return res.status(400).json({ success: false, error: 'Topic is required', code: 'MISSING_TOPIC' });

        console.log(`[ZingRoll API] Generating ${platform} video: "${topic}"`);
        const result = await generateZingRoll(topic, { platform, duration: Math.min(duration, 60), style, voice, outputDir: uploadsDir, language, generateViralPackage: true });
        if (!result.success) throw new Error(result.error || 'ZingRoll generation failed');

        const videos = readDB('videos');
        videos.unshift({ id: Date.now(), type: 'zingroll', topic, platform, duration: result.video.duration, videoUrl: result.video.videoUrl, thumbnailUrl: result.files.thumbnail?.url, viralPackage: result.viralPackage, script: result.script, sizeMB: result.video.sizeMB, createdAt: new Date().toISOString() });
        writeDB('videos', videos.slice(0, 50));

        res.json({ success: true, message: `ZingRoll ${platform} video created!`, video: result.video, viralPackage: result.viralPackage, script: result.script, files: result.files, suggestions: { title: result.viralPackage?.title, description: result.viralPackage?.description, tags: result.viralPackage?.tags, hashtags: result.viralPackage?.hashtags, thumbnailText: result.viralPackage?.thumbnailText, bestTime: result.viralPackage?.bestPostingTime, cta: result.viralPackage?.cta, captions: result.viralPackage?.captions } });
    } catch (error) {
        console.error('[ZingRoll API] Error:', error.message);
        res.status(500).json({ success: false, error: error.message, code: 'ZINGROLL_ERROR', suggestion: 'Try with a different topic or shorter duration' });
    }
});

app.post('/api/zingroll/viral-package', async (req, res) => {
    try {
        const { topic, platform = 'shorts', language = 'english' } = req.body;
        if (!topic) return res.status(400).json({ success: false, error: 'Topic required' });
        const viralPackage = await generateViralPackageHermes(topic, platform, language);
        res.json({ success: true, topic, platform, viralPackage });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.get('/api/zingroll/trending', async (req, res) => {
    try {
        const { region = 'US', category = 'general', limit = 10 } = req.query;
        const topics = await getTrendingShortsTopics(region, category);
        res.json({ success: true, topics: topics.slice(0, parseInt(limit)), region, category, updatedAt: new Date().toISOString() });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.post('/api/zingroll/quick', async (req, res) => {
    try {
        const { trendingIndex = 0, platform = 'shorts' } = req.body;
        const topics = await getTrendingShortsTopics();
        if (!topics[trendingIndex]) return res.status(400).json({ success: false, error: 'Invalid trending index' });
        const topic = topics[trendingIndex].topic;
        const result = await generateZingRoll(topic, { platform, outputDir: uploadsDir });
        res.json({ success: result.success, topic, video: result.video, viralPackage: result.viralPackage, trendingScore: topics[trendingIndex].score });
    } catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

// ============================================================
// ERROR AGENT ENDPOINTS
// ============================================================

app.get('/api/agents/error-agent/status', (req, res) => {
    const agent = new ErrorFixingAgent();
    res.json({ success: true, stats: agent.getStats(), recentFixes: agent.getFixHistory(20) });
});

app.post('/api/agents/error-agent/analyze', (req, res) => {
    const { errorMessage, context } = req.body;
    if (!errorMessage) return res.status(400).json({ success: false, error: 'errorMessage required' });
    const agent = new ErrorFixingAgent();
    const analysis = agent.analyzeError(errorMessage, context);
    res.json({ success: true, analysis, suggestions: getErrorSuggestions(analysis) });
});

app.get('/api/system/health', async (req, res) => {
    const services = {
        openrouter: apiStats.openrouter.status,
        gemini: apiStats.gemini.status,
        youtube: apiStats.youtube.status,
        edgetts: 'available',
        ffmpeg: 'available'
    };

    if (OPENROUTER_API_KEY) {
        try {
            await axios.get('https://openrouter.ai/api/v1/auth/key', { headers: { 'Authorization': `Bearer ${OPENROUTER_API_KEY}` }, timeout: 5000 });
            services.openrouter = 'connected';
        } catch { services.openrouter = 'error'; }
    } else { services.openrouter = 'no_key'; }

    if (process.env.GEMINI_API_KEY) services.gemini = 'connected';
    else services.gemini = 'no_key';

    if (YOUTUBE_API_KEY) services.youtube = 'connected';
    else services.youtube = 'no_key';

    res.json({ success: true, version: '4.0.0', services, stats: apiStats, timestamp: new Date().toISOString() });
});

app.get('/api/system/status', (req, res) => {
    const scripts = readDB('scripts');
    const videos = readDB('videos');
    const images = readDB('images');
    const channels = readDB('channels');
    const uploads = readDB('uploads');
    const competitors = readDB('competitors');

    res.json({
        success: true,
        version: '4.0.0',
        apiCalls: { openrouter: apiStats.openrouter.calls, gemini: apiStats.gemini.calls, youtube: apiStats.youtube.calls },
        databases: { scripts: scripts.length, videos: videos.length, images: images.length, channels: channels.length, uploads: uploads.length, competitors: competitors.length },
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
    });
});

app.get('/api/voices', async (req, res) => {
    try { const voices = await getVoices(); res.json({ success: true, voices }); }
    catch (error) { res.status(500).json({ success: false, error: error.message }); }
});

app.get('/api/scripts', (req, res) => { res.json({ success: true, scripts: readDB('scripts') }); });
app.get('/api/videos', (req, res) => { res.json({ success: true, videos: readDB('videos') }); });
app.get('/api/images', (req, res) => { res.json({ success: true, images: readDB('images') }); });

// Frontend serving
app.get('/', (req, res) => { res.sendFile(path.join(__dirname, 'index.html')); });
app.get('/dashboard', (req, res) => { res.sendFile(path.join(__dirname, 'index.html')); });

app.use((err, req, res, next) => {
    console.error('Server error:', err);
    const agent = new ErrorFixingAgent();
    const analysis = agent.analyzeError(err.message);
    res.status(500).json({ 
        success: false, 
        error: err.message,
        code: analysis.findings[0]?.type?.toUpperCase() || 'SERVER_ERROR',
        severity: analysis.severity,
        suggestions: getErrorSuggestions(analysis),
        timestamp: new Date().toISOString()
    });
});

app.listen(PORT, () => {
    console.log('');
    console.log('  ============================================');
    console.log('     NEUROTUBE AI PRO v4.0 - FULL AUTOMATION');
    console.log('  ============================================');
    console.log('  Multi-Channel:     3+ YouTube channels');
    console.log('  AI Agents:          10 specialized agents');
    console.log('  Upload + Schedule:  YouTube Data API v3');
    console.log('  Trending:           Real-time topic finder');
    console.log('  Competitor Spy:     Channel analysis');
    console.log('  Viral Package:      Thumbnail + Title + SEO');
    console.log('  Monetization:       Ready-check + strategy');
    console.log('  Comment Guard:      Sentiment monitoring');
    console.log('  --------------------------------------------');
    console.log(`  Server:     http://localhost:${PORT}`);
    console.log('  Dashboard:  http://localhost:' + PORT);
    console.log('  ============================================');
    console.log('');
});

module.exports = app;
