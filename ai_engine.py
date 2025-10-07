from flask import Flask, request, jsonify
import torch
import base64
import io
import os
import gc
import logging
from PIL import Image
from flask import send_file

# Optional Edge TTS
try:
    import edge_tts
    HAS_EDGE_TTS = True
except Exception:
    HAS_EDGE_TTS = False

# Optional yt_dlp
try:
    import yt_dlp
    HAS_YT = True
except Exception:
    HAS_YT = False

# Configure logging
logging.basicConfig(level=logging.INFO)
logger = logging.getLogger(__name__)

app = Flask(__name__)

# Global model storage
models = {
    'text': None,
    'image': None,
    'text_tokenizer': None
}

# GPU Detection
DEVICE = "cuda" if torch.cuda.is_available() else "cpu"
logger.info(f"🚀 Running on: {DEVICE.upper()}")

def load_text_model():
    """Load GPT-style text generation model"""
    if models['text'] is None:
        try:
            from transformers import AutoModelForCausalLM, AutoTokenizer
            
            model_name = "microsoft/DialoGPT-medium"
            
            logger.info(f"Loading text model: {model_name}")
            models['text_tokenizer'] = AutoTokenizer.from_pretrained(model_name)
            models['text'] = AutoModelForCausalLM.from_pretrained(model_name)
            models['text'].to(DEVICE)
            models['text'].eval()
            
            logger.info("✅ Text model loaded successfully")
        except Exception as e:
            logger.error(f"❌ Failed to load text model: {e}")
            raise
    
    return models['text'], models['text_tokenizer']

def load_image_model():
    """Load Stable Diffusion model"""
    if models['image'] is None:
        try:
            from diffusers import StableDiffusionPipeline
            
            model_id = "runwayml/stable-diffusion-v1-5"
            
            logger.info(f"Loading image model: {model_id}")
            
            if DEVICE == "cuda":
                pipe = StableDiffusionPipeline.from_pretrained(
                    model_id,
                    torch_dtype=torch.float16,
                    safety_checker=None,
                    requires_safety_checker=False
                )
                pipe = pipe.to(DEVICE)
            else:
                pipe = StableDiffusionPipeline.from_pretrained(
                    model_id,
                    safety_checker=None,
                    requires_safety_checker=False
                )
                pipe = pipe.to(DEVICE)
            
            models['image'] = pipe
            logger.info("✅ Image model loaded successfully")
        except Exception as e:
            logger.error(f"❌ Failed to load image model: {e}")
            raise
    
    return models['image']

def generate_text(prompt, max_length=150):
    """Generate text using GPT-style model"""
    try:
        model, tokenizer = load_text_model()
        
        inputs = tokenizer.encode(prompt + tokenizer.eos_token, return_tensors="pt")
        inputs = inputs.to(DEVICE)
        
        with torch.no_grad():
            outputs = model.generate(
                inputs,
                max_length=max_length,
                temperature=0.7,
                top_p=0.9,
                do_sample=True,
                pad_token_id=tokenizer.eos_token_id
            )
        
        response = tokenizer.decode(outputs[0], skip_special_tokens=True)
        
        if response.startswith(prompt):
            response = response[len(prompt):].strip()
        
        return response if response else "I understand. Could you tell me more?"
        
    except Exception as e:
        logger.error(f"Text generation error: {e}")
        return f"Error generating text: {str(e)}"

def generate_image(prompt):
    """Generate image using Stable Diffusion"""
    try:
        pipe = load_image_model()
        
        logger.info(f"Generating image for: {prompt}")
        
        if DEVICE == "cuda":
            image = pipe(
                prompt,
                num_inference_steps=20,
                guidance_scale=7.5,
                height=512,
                width=512
            ).images[0]
        else:
            image = pipe(
                prompt,
                num_inference_steps=15,
                guidance_scale=7.0,
                height=384,
                width=384
            ).images[0]
        
        buffered = io.BytesIO()
        image.save(buffered, format="PNG")
        img_base64 = base64.b64encode(buffered.getvalue()).decode('utf-8')
        
        logger.info("✅ Image generated successfully")
        return img_base64
        
    except Exception as e:
        logger.error(f"Image generation error: {e}")
        raise

def generate_video(prompt):
    """Generate simple video from text prompt using image sequences"""
    try:
        logger.info(f"Generating video for: {prompt}")
        
        pipe = load_image_model()
        
        # Generate 4 different images for the video with different seeds
        frames = []
        seeds = [42, 123, 456, 789]  # Different seeds for variety
        
        for i, seed in enumerate(seeds):
            logger.info(f"Generating frame {i+1}/4")
            
            # Use different seeds for variety
            generator = torch.Generator(device=DEVICE).manual_seed(seed)
            
            if DEVICE == "cuda":
                image = pipe(
                    prompt,
                    num_inference_steps=15,
                    guidance_scale=7.0,
                    height=256,
                    width=256,
                    generator=generator
                ).images[0]
            else:
                image = pipe(
                    prompt,
                    num_inference_steps=12,
                    guidance_scale=7.0,
                    height=256,
                    width=256,
                    generator=generator
                ).images[0]
            
            frames.append(image)
        
        # Create animated GIF
        buffered = io.BytesIO()
        
        frames[0].save(
            buffered,
            format='GIF',
            save_all=True,
            append_images=frames[1:],
            duration=500,  # 500ms per frame
            loop=0,
            optimize=True
        )
        
        video_base64 = base64.b64encode(buffered.getvalue()).decode('utf-8')
        logger.info("✅ Video generated successfully (GIF format)")
        return video_base64
        
    except Exception as e:
        logger.error(f"Video generation error: {e}")
        # Fallback to single image
        try:
            logger.info("Using fallback: single image")
            img_base64 = generate_image(prompt)
            return img_base64
        except Exception as fallback_error:
            logger.error(f"Fallback also failed: {fallback_error}")
            raise

@app.route('/health', methods=['GET'])
def health_check():
    """Health check endpoint"""
    return jsonify({
        'status': 'healthy',
        'device': DEVICE,
        'models_loaded': {
            'text': models['text'] is not None,
            'image': models['image'] is not None
        },
        'yt_dlp': HAS_YT
    })

@app.route('/yt/search', methods=['GET'])
def yt_search():
    if not HAS_YT:
        return jsonify({'error': 'yt_dlp not installed'}), 500
    q = request.args.get('q', '').strip()
    if not q:
        return jsonify({'error': 'missing q'}), 400
    try:
        ydl_opts = {
            'quiet': True,
            'skip_download': True,
            'noplaylist': True,
            'default_search': 'ytsearch10'
        }
        entries = []
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(q, download=False)
            if 'entries' in info:
                for e in info['entries'][:10]:
                    entries.append({
                        'id': e.get('id'),
                        'title': e.get('title'),
                        'url': e.get('webpage_url') or f"https://www.youtube.com/watch?v={e.get('id')}",
                        'duration': e.get('duration'),
                        'uploader': e.get('uploader'),
                        'view_count': e.get('view_count')
                    })
        return jsonify({'results': entries})
    except Exception as e:
        logger.error(f"YT search error: {e}")
        return jsonify({'error': str(e)}), 500

@app.route('/yt/download', methods=['POST'])
def yt_download():
    if not HAS_YT:
        return jsonify({'error': 'yt_dlp not installed'}), 500
    data = request.get_json() or {}
    url = data.get('url')
    kind = data.get('type', 'audio')  # 'audio' or 'video'
    if not url:
        return jsonify({'error': 'missing url'}), 400
    try:
        temp_dir = os.path.join(os.getcwd(), 'temp')
        os.makedirs(temp_dir, exist_ok=True)
        outtmpl = os.path.join(temp_dir, 'yt_%(id)s.%(ext)s')
        if kind == 'audio':
            ydl_opts = {
                'format': 'bestaudio/best',
                'quiet': True,
                'outtmpl': outtmpl,
                'postprocessors': [{
                    'key': 'FFmpegExtractAudio',
                    'preferredcodec': 'mp3',
                    'preferredquality': '192'
                }]
            }
        else:
            ydl_opts = {
                'format': 'best[height<=720]/best',
                'quiet': True,
                'outtmpl': outtmpl
            }
        filepath = None
        with yt_dlp.YoutubeDL(ydl_opts) as ydl:
            info = ydl.extract_info(url, download=True)
            if 'requested_downloads' in info and info['requested_downloads']:
                filepath = info['requested_downloads'][0]['filepath']
            else:
                filepath = ydl.prepare_filename(info)
        if not filepath or not os.path.exists(filepath):
            return jsonify({'error': 'download failed'}), 500
        # Return file inline
        return send_file(filepath, as_attachment=True)
    except Exception as e:
        logger.error(f"YT download error: {e}")
        return jsonify({'error': str(e)}), 500

@app.route('/tts', methods=['POST'])
def tts():
    try:
        data = request.get_json()
        if not data or 'text' not in data:
            return jsonify({'error': 'No text provided'}), 400
        text = data['text']
        voice = data.get('voice', 'hi-IN-MadhurNeural')

        if HAS_EDGE_TTS:
            out_path = os.path.join('/tmp' if os.name != 'nt' else os.getcwd(), f'tts_{os.getpid()}.mp3')
            async def synth():
                communicate = edge_tts.Communicate(text, voice=voice)
                with open(out_path, 'wb') as f:
                    async for chunk in communicate.stream():
                        if chunk["type"] == "audio":
                            f.write(chunk["data"]) 
            import asyncio
            asyncio.run(synth())
            return send_file(out_path, mimetype='audio/mpeg')
        else:
            # Fallback: return empty to signal failure
            return jsonify({'error': 'edge-tts not installed'}), 500
    except Exception as e:
        logger.error(f"TTS error: {e}")
        return jsonify({'error': str(e)}), 500

@app.route('/generate', methods=['POST'])
def generate():
    """Main generation endpoint"""
    try:
        data = request.get_json()
        
        if not data:
            return jsonify({'error': 'No data provided'}), 400
        
        mode = data.get('mode', 'img')
        prompt = data.get('prompt', '')
        
        if not prompt:
            return jsonify({'error': 'No prompt provided'}), 400
        
        logger.info(f"Request - Mode: {mode}, Prompt: {prompt[:50]}...")
        
        if mode == 'txt':
            response_text = generate_text(prompt)
            return jsonify({
                'response': response_text,
                'mode': 'txt'
            })
        
        elif mode == 'img':
            img_base64 = generate_image(prompt)
            return jsonify({
                'image': img_base64,
                'mode': 'img'
            })
        
        elif mode == 'vid':
            video_base64 = generate_video(prompt)
            return jsonify({
                'video': video_base64,
                'mode': 'vid'
            })
        
        else:
            return jsonify({'error': f'Invalid mode: {mode}'}), 400
        
    except Exception as e:
        logger.error(f"Generation error: {e}")
        return jsonify({'error': str(e)}), 500
    finally:
        if DEVICE == "cuda":
            torch.cuda.empty_cache()
        gc.collect()

@app.route('/flux', methods=['POST'])
def flux_generate():
    """Flux AI image generation endpoint"""
    try:
        data = request.get_json()
        
        if not data or 'prompt' not in data:
            return jsonify({'error': 'No prompt provided'}), 400
        
        prompt = data['prompt']
        logger.info(f"Flux AI Request - Prompt: {prompt[:50]}...")
        
        # Use the same image generation but with Flux-optimized settings
        img_base64 = generate_flux_image(prompt)
        return jsonify({
            'image': img_base64,
            'mode': 'flux'
        })
        
    except Exception as e:
        logger.error(f"Flux generation error: {e}")
        return jsonify({'error': str(e)}), 500
    finally:
        if DEVICE == "cuda":
            torch.cuda.empty_cache()
        gc.collect()

def generate_flux_image(prompt):
    """Generate image using Flux-optimized settings"""
    try:
        pipe = load_image_model()
        
        logger.info(f"Generating Flux image for: {prompt}")
        
        # Enhanced prompt for better quality
        enhanced_prompt = f"high quality, detailed, professional, {prompt}, 4k, ultra realistic, masterpiece"
        
        if DEVICE == "cuda":
            image = pipe(
                enhanced_prompt,
                num_inference_steps=30,  # More steps for better quality
                guidance_scale=8.0,     # Higher guidance for better prompt following
                height=768,              # Higher resolution
                width=768
            ).images[0]
        else:
            image = pipe(
                enhanced_prompt,
                num_inference_steps=25,
                guidance_scale=7.5,
                height=512,
                width=512
            ).images[0]
        
        buffered = io.BytesIO()
        image.save(buffered, format="PNG")
        img_base64 = base64.b64encode(buffered.getvalue()).decode('utf-8')
        
        logger.info("✅ Flux image generated successfully")
        return img_base64
        
    except Exception as e:
        logger.error(f"Flux image generation error: {e}")
        raise

if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    logger.info(f"🚀 Starting AI Engine on port {port}")
    app.run(host='0.0.0.0', port=port, debug=False)