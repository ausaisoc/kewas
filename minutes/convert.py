"""Build two Gemma 4 Q4 decoder graphs sharing external base weights."""
import json
import numpy as np
import onnx
from onnx import helper as h, numpy_helper
from safetensors.numpy import load_file

def build(kind):
    model = onnx.load('decoder_model_merged_q4.onnx', load_external_data=False)
    weights = load_file(kind+'-adapters.safetensors')
    scale = json.load(open(kind+'-adapter_config.json'))['lora_parameters']['scale']
    graph = model.graph
    nodes = list(graph.node)
    del graph.node[:]

    def projection(x, name, gain):
        # ORT MatMulNBits packs consecutive input features low nibble first.
        matrix = weights.pop(name).astype(np.float32) * gain
        k,n = matrix.shape
        blocks = matrix.T.reshape(n,k//16,16)
        scales = np.maximum(np.abs(blocks).max(axis=-1)/7,1e-12)
        q = (np.rint(blocks/scales[...,None]).clip(-7,7)+8).astype(np.uint8)
        packed = q[...,::2] | (q[...,1::2]<<4)
        graph.initializer.extend([numpy_helper.from_array(packed,name+'.q'),numpy_helper.from_array(scales.flatten(),name+'.s')])
        graph.node.append(h.make_node('MatMulNBits',[x,name+'.q',name+'.s'],[name],name=name,domain='com.microsoft',K=k,N=n,bits=4,block_size=16))
        return name

    for node in nodes:
        if node.op_type != 'MatMulNBits' or not node.name.startswith('/model/layers.'):
            graph.node.append(node)
            continue
        key = 'language_model.'+node.name[1:].rsplit('/',1)[0].replace('/per_layer/','/').replace('/attn/','/self_attn/').replace('/','.')
        keys = [key.replace('gate_up_proj',v) for v in ['gate_proj','up_proj']] if key.endswith('gate_up_proj') else [key]
        out = node.output[0]
        node.output[0] = out+'.base'
        graph.node.append(node)
        parts = []
        for part in keys:
            a = projection(node.input[0],part+'.lora_a',1)
            parts.append(projection(a,part+'.lora_b',scale))
        if len(parts)>1:
            graph.node.append(h.make_node('Concat',parts,[key],axis=-1))
            parts = [key]
        graph.node.append(h.make_node('Add',[node.output[0],parts[0]],[out]))
    assert not weights, list(weights)[:5]
    path = 'minutes-'+kind+'-gemma4-e2b-int4.onnx'
    onnx.save(model,path)
    import onnxruntime as ort
    ort.InferenceSession(path, providers=["CPUExecutionProvider"])
    print(path,'validated')

for role in ('notes','tidy'):
    build(role)
