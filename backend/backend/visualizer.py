import networkx as nx
import matplotlib.pyplot as plt
import numpy as np

def format(value):
    """Return a compact string for scalar or tensor values."""
    array = np.asarray(value, dtype=np.float64)
    if array.size == 1:
        return f"{float(array.reshape(-1)[0]):.2f}"
    return f"shape={array.shape}, mean={array.mean():.2f}"

def visualize_system(last_element):
    """
    Generates a visual representation of the computational graph 
    starting from the last_element and tracing back its lineage.
    """
    # Create a Directed Graph object
    graph = nx.DiGraph()
    visited = set()

    def build_graph(node):
        if node not in visited:
            visited.add(node)
            # Use the memory address (id) as a unique identifier for each node
            node_id = id(node)
            
            # Create a label with the node name plus compact value/gradient info.
            node_label = (
                f"{node.label}\n"
                f"V: {format(node.value)}\n"
                f"G: {format(node.gradient)}"
            )
            graph.add_node(node_id, label=node_label)
            
            for operand in node.operands:
                build_graph(operand)
                # The edge (arrow) represents the dependency from operand to result
                graph.add_edge(id(operand), node_id)

    # Start building the graph from the root (last element)
    build_graph(last_element)

    # Layout configuration: 'spring_layout' calculates node positions 
    # to minimize overlapping and improve clarity.
    #layout_pos = nx.spring_layout(graph, k=1.5, iterations=50)
    layout_pos = nx.spring_layout(graph, iterations=5)

    plt.figure(figsize=(15, 10))
    
    # Draw the nodes and edges
    nx.draw(
        graph, 
        layout_pos, 
        labels=nx.get_node_attributes(graph, 'label'),
        with_labels=True, 
        node_size=5000, 
        node_color="#A0CBE2", 
        font_size=7, 
        font_weight="bold",
        arrows=True,
        arrowsize=20,
        edge_color="gray",
        width=1.5
    )

    plt.title("Scillion - Genetic Computational Graph")
    
    # Open an interactive window 
    plt.show() 
    
    # Save as a high-resolution image file
    # plt.savefig("computation_graph.png", dpi=300, bbox_inches='tight')